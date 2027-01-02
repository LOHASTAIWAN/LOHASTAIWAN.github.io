#!/usr/bin/env python3
"""
LOHASTAIWAN Published HTML Sites Auto-Scanner & Dual-Slot Sync Engine.

Features:
  - Scans all GitHub repositories owned by LOHASTAIWAN and identifies every
    project with HTML content and a publicly published URL (HTTP 200 verified).
  - Dual-slot daily scheduling (08:30 Taipei AM / 15:30 Taipei PM) with
    canonical slot IDs (YYYY-MM-DD-am / YYYY-MM-DD-pm) and strict (date, slot)
    deduplication in data/sync_history.json.
  - Content-hash diff engine: skips writing when there are no substantive site
    or metadata changes, eliminating noisy empty timestamp-only commits.
  - Auto-detects multi-cron schedules (e.g. 08:00 & 15:00 dual-slot workflows)
    across tracked repositories.
  - Outputs data/sites.json, data/sync_history.json, and README.md.

Zero external dependencies (Python 3.10+ standard library only).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

OWNER = os.environ.get("SCAN_OWNER", "LOHASTAIWAN")
ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
OVERRIDES_PATH = DATA_DIR / "overrides.json"
OUTPUT_JSON_PATH = DATA_DIR / "sites.json"
SYNC_HISTORY_PATH = DATA_DIR / "sync_history.json"
README_PATH = ROOT_DIR / "README.md"

TAIPEI_TZ = timezone(timedelta(hours=8))
MAX_HISTORY_ENTRIES = 60

SLOT_META = {
    "am": {"slot": "am", "time_label": "08:30", "label": "08:30 晨間", "short": "晨間版"},
    "pm": {"slot": "pm", "time_label": "15:30", "label": "15:30 午後", "short": "午後版"},
}

THEMES = [
    {
        "id": "finance",
        "label": "財經投資與市場情報",
        "short_label": "財經情報",
        "index": "01",
        "description": "買方機構視角科技供應鏈情報、固定收益壓力測試與市場反轉監控儀表板。",
    },
    {
        "id": "ai-tools",
        "label": "AI 實戰與開發工具",
        "short_label": "AI 與工具",
        "index": "02",
        "description": "全球 AI Agent 雙刊策展、Gemini 對話知識庫、Antigravity 實戰指南與 GitHub 手冊。",
    },
    {
        "id": "counseling-law",
        "label": "法治、性平與輔導思辨",
        "short_label": "法治輔導",
        "index": "03",
        "description": "青少年法治界線、青春期性平互動電子書與人際界線班級思辨教材。",
    },
    {
        "id": "it-edu",
        "label": "國中資訊科技互動闖關",
        "short_label": "資訊闖關",
        "index": "04",
        "description": "對應 108 課綱的遊戲化任務平台，涵蓋雲端搜尋、數位足跡、試算表與瀏覽器實作。",
    },
    {
        "id": "admission-campus",
        "label": "升學簡章與校務系統",
        "short_label": "升學校務",
        "index": "05",
        "description": "中投區免試入學比序模擬、實用技能學程簡章檢索與跨站教師驗證基礎設施。",
    },
    {
        "id": "general",
        "label": "其他數位作品",
        "short_label": "其他作品",
        "index": "06",
        "description": "最新上線或跨領域之公開互動 HTML 專案。",
    },
]

NATURES = [
    {"id": "automated-intel", "label": "自動化情報站"},
    {"id": "dashboard", "label": "決策分析儀表板"},
    {"id": "interactive-learning", "label": "互動教學與電子書"},
    {"id": "gamified-quest", "label": "遊戲化闖關"},
    {"id": "infrastructure", "label": "共用平台與基礎設施"},
]

STATUSES = [
    {"id": "editing", "label": "編修中", "description": "近 14 天內有程式碼提交或存在進行中的修訂"},
    {"id": "automated", "label": "每日自動運行", "description": "已上線並由排程自動化持續更新內容"},
    {"id": "completed", "label": "已完成", "description": "已穩定公開發佈且近期無進行中修改"},
]

THEME_KEYWORDS: list[tuple[str, list[str]]] = [
    ("finance", ["finance", "bond", "market", "stock", "invest", "macro", "radar", "財經", "公司債", "投資", "市場", "供應鏈", "buy-side"]),
    ("counseling-law", ["court", "law", "sexed", "counseling", "boundary", "法治", "犯罪", "青春期", "輔導", "界線", "性平"]),
    ("it-edu", ["quest", "chrome", "game", "資訊科技", "108", "闖關", "試算表", "數位足跡", "特務"]),
    ("admission-campus", ["chotou", "admission", "psp", "cyhs", "teacher-auth", "免試", "簡章", "學程", "升學", "長億", "教師驗證"]),
    ("ai-tools", ["ai", "agent", "gemini", "antigravity", "github", "interactive-hub", "prompt", "skill", "git", "工具", "archive"]),
]

NATURE_KEYWORDS: list[tuple[str, list[str]]] = [
    ("gamified-quest", ["quest", "game", "闖關", "特務", "挑戰賽", "大作戰"]),
    ("infrastructure", ["auth", "sso", "hub", "總站", "驗證中心", "共用模組"]),
    ("dashboard", ["dashboard", "radar", "simulator", "docusheet", "儀表板", "監控", "簡章", "壓力測試", "比序"]),
    ("interactive-learning", ["ebook", "guide", "encyclopedia", "sim", "電子書", "指南", "學院", "教學", "思辨", "模擬", "法治"]),
]

IGNORE_HTML_PREFIXES = ("node_modules/", ".git/", "vendor/", "templates/", "test/", "tests/", "__pycache__/")
IGNORE_SUBPAGE_NAMES = {"index.html", "404.html", "offline.html"}

# Must match the FNV-1a personal allowlist in hub-return.js (Fail-Closed: all other repos default to teacher_only)
PERSONAL_ONLY_REPOS = {
    "daily-ai-agent-ideas",
    "finance-intel-agent",
    "us-ig-bond-dashboard",
    "ai-market-reversal-radar",
    "gemini-archive",
    "gemini-chat-archive",
    "interactive-hub",
    "github-interactive-guide",
}


def resolve_slot(now_tpe: datetime, requested_slot: str = "auto") -> dict[str, str]:
    slot_norm = (requested_slot or "auto").strip().lower()
    if slot_norm not in ("auto", "am", "pm"):
        raise ValueError(f"Invalid target slot: {requested_slot!r} (expected auto, am, or pm)")
    resolved = ("am" if now_tpe.hour < 12 else "pm") if slot_norm == "auto" else slot_norm
    meta = dict(SLOT_META[resolved])
    meta["date"] = now_tpe.strftime("%Y-%m-%d")
    meta["sync_id"] = f"{meta['date']}-{resolved}"
    return meta


def has_gh_cli() -> bool:
    return shutil.which("gh") is not None


def get_token() -> str:
    return os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""


def github_api(path: str, *, include_headers: bool = False) -> tuple[Any, dict[str, str]]:
    """Call GitHub REST API using token (Actions) or gh CLI (Antigravity VM)."""
    clean_path = path.lstrip("/")
    token = get_token()

    if token or not has_gh_cli():
        url = f"https://api.github.com/{clean_path}"
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "LOHASTAIWAN-Site-Scanner/2.0",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return json.loads(body), resp_headers

    cmd = ["gh", "api", clean_path]
    if include_headers:
        cmd.append("-i")
    raw = subprocess.check_output(cmd, stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")
    if not include_headers:
        return json.loads(raw), {}

    sep = "\r\n\r\n" if "\r\n\r\n" in raw else "\n\n"
    head, _, body = raw.partition(sep)
    while body.startswith("HTTP/"):
        head, _, body = body.partition(sep)
    hdrs: dict[str, str] = {}
    for line in head.splitlines()[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            hdrs[k.strip().lower()] = v.strip()
    return json.loads(body), hdrs


def fetch_all_repos(owner: str) -> list[dict[str, Any]]:
    repos: list[dict[str, Any]] = []
    page = 1
    while True:
        batch, _ = github_api(f"users/{owner}/repos?per_page=100&type=owner&sort=pushed&page={page}")
        if not isinstance(batch, list) or not batch:
            break
        repos.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    return repos


def fetch_html_files(owner: str, repo: str, branch: str) -> list[str]:
    if not branch:
        return []
    try:
        tree, _ = github_api(f"repos/{owner}/{repo}/git/trees/{urllib.parse.quote(branch)}?recursive=1")
    except Exception:
        return []
    paths: list[str] = []
    for item in tree.get("tree", []):
        if item.get("type") != "blob":
            continue
        p = item.get("path", "")
        if not p.lower().endswith(".html"):
            continue
        if any(p.startswith(prefix) for prefix in IGNORE_HTML_PREFIXES):
            continue
        paths.append(p)
    return sorted(paths)


def fetch_repo_file_text(owner: str, repo: str, file_path: str) -> str:
    encoded = urllib.parse.quote(file_path, safe="/")
    data, _ = github_api(f"repos/{owner}/{repo}/contents/{encoded}")
    content = data.get("content", "")
    if not content:
        return ""
    return base64.b64decode(content).decode("utf-8", errors="replace")


def extract_html_meta(html_text: str) -> tuple[str, str]:
    title = ""
    description = ""
    m_title = re.search(r"<title[^>]*>(.*?)</title>", html_text, re.S | re.I)
    if m_title:
        title = html.unescape(re.sub(r"\s+", " ", m_title.group(1))).strip()
    m_desc = re.search(
        r'<meta[^>]+name=["\']description["\'][^>]+content=["\'](.*?)["\']',
        html_text,
        re.S | re.I,
    )
    if not m_desc:
        m_desc = re.search(
            r'<meta[^>]+content=["\'](.*?)["\'][^>]+name=["\']description["\']',
            html_text,
            re.S | re.I,
        )
    if m_desc:
        description = html.unescape(re.sub(r"\s+", " ", m_desc.group(1))).strip()
    return title, description


def probe_live_url(url: str) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; LOHASTAIWAN-Site-Scanner/2.1)",
            "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=14) as resp:
            status = getattr(resp, "status", 200)
            content_type = resp.headers.get("Content-Type", "")
            raw = resp.read(524288).decode("utf-8", errors="replace")
            title, desc = extract_html_meta(raw)
            has_hub_return = (
                "lohastaiwan.github.io/hub-return.js" in raw
                or 'href="https://lohastaiwan.github.io/"' in raw
                or "href='https://lohastaiwan.github.io/'" in raw
            )
            return {
                "ok": 200 <= status < 400 and ("html" in content_type.lower() or "<html" in raw.lower() or "<!doctype html" in raw.lower()),
                "status": status,
                "final_url": resp.geturl(),
                "title": title,
                "description": desc,
                "has_hub_return": has_hub_return,
            }
    except urllib.error.HTTPError as e:
        return {"ok": False, "status": e.code, "final_url": url, "title": "", "description": "", "has_hub_return": False}
    except Exception:
        return {"ok": False, "status": 0, "final_url": url, "title": "", "description": "", "has_hub_return": False}


NAV_CHORE_PREFIXES = (
    "feat(nav): add unified back-to-hub button",
    "feat(nav): add back-to-hub return button",
)


def fetch_commit_stats(owner: str, repo: str, branch: str) -> dict[str, Any]:
    if not branch:
        return {"count": 0, "latest_message": "", "latest_date": ""}
    try:
        commits, hdrs = github_api(f"repos/{owner}/{repo}/commits?sha={urllib.parse.quote(branch)}&per_page=1", include_headers=True)
        link = hdrs.get("link", "")
        m = re.search(r'[?&]page=(\d+)>;\s*rel="last"', link)
        total_count = int(m.group(1)) if m else len(commits)
    except Exception:
        commits = []
        total_count = 0

    # Fetch recent commits to find the latest substantive content commit (skipping nav-button injection commits)
    try:
        recent, _ = github_api(f"repos/{owner}/{repo}/commits?sha={urllib.parse.quote(branch)}&per_page=15")
    except Exception:
        recent = commits

    chosen = None
    if isinstance(recent, list) and recent:
        for item in recent:
            msg = (item.get("commit", {}).get("message") or "").splitlines()[0].strip()
            if not any(msg.startswith(pfx) for pfx in NAV_CHORE_PREFIXES):
                chosen = item
                break
        if chosen is None:
            chosen = recent[0]

    latest_message = ""
    latest_date = ""
    if chosen:
        latest_message = (chosen.get("commit", {}).get("message") or "").splitlines()[0].strip()
        latest_date = chosen.get("commit", {}).get("committer", {}).get("date") or ""

    return {
        "count": total_count,
        "latest_message": latest_message,
        "latest_date": latest_date,
    }


def format_cron_taipei_times(crons: list[str]) -> list[str]:
    """Convert standard 5-field UTC cron expressions (minute hour * * *) to Taipei HH:MM labels."""
    times: list[str] = []
    for expr in crons:
        parts = expr.strip().split()
        if len(parts) < 2:
            continue
        m_str, h_str = parts[0], parts[1]
        if m_str.isdigit() and h_str.isdigit():
            tpe_h = (int(h_str) + 8) % 24
            tpe_m = int(m_str)
            label = f"{tpe_h:02d}:{tpe_m:02d}"
            if label not in times:
                times.append(label)
    return sorted(times)


def fetch_workflow_automation(owner: str, repo: str) -> dict[str, Any]:
    """Detect whether repo has single or multi-slot scheduled GitHub Actions workflows."""
    try:
        wf_data, _ = github_api(f"repos/{owner}/{repo}/actions/workflows")
    except Exception:
        return {"has_schedule": False, "workflow_names": [], "cron_expressions": [], "schedule_times_taipei": [], "schedule_label": ""}

    names: list[str] = []
    crons: list[str] = []
    has_schedule = False
    for wf in wf_data.get("workflows", []):
        if wf.get("state") != "active":
            continue
        wf_path = wf.get("path", "")
        wf_name = wf.get("name", "")
        if wf_path.startswith("dynamic/"):
            continue
        names.append(wf_name)
        if wf_path.startswith(".github/workflows/"):
            try:
                yml_text = fetch_repo_file_text(owner, repo, wf_path)
                if re.search(r"^\s*schedule\s*:", yml_text, re.M):
                    found = re.findall(r'cron\s*:\s*["\']([^"\']+)["\']', yml_text)
                    if found:
                        has_schedule = True
                        crons.extend(found)
            except Exception:
                pass

    tpe_times = format_cron_taipei_times(crons)
    schedule_label = ""
    if has_schedule:
        if len(tpe_times) >= 2:
            schedule_label = f"每日 {' / '.join(tpe_times)} 雙時段" if len(tpe_times) == 2 else f"每日 {len(tpe_times)} 時段排程"
        elif len(tpe_times) == 1:
            schedule_label = f"每日 {tpe_times[0]} 排程"
        else:
            schedule_label = "每日排程"

    return {
        "has_schedule": has_schedule,
        "workflow_names": names,
        "cron_expressions": crons,
        "schedule_times_taipei": tpe_times,
        "schedule_label": schedule_label,
    }


def fetch_open_pr_count(owner: str, repo: str) -> int:
    try:
        prs, _ = github_api(f"repos/{owner}/{repo}/pulls?state=open&per_page=10")
        return len(prs) if isinstance(prs, list) else 0
    except Exception:
        return 0


def is_garbled(text: str) -> bool:
    if not text:
        return True
    return bool(re.search(r"\?{4,}", text))


def clean_title(raw_title: str, fallback_slug: str) -> str:
    if not raw_title or is_garbled(raw_title):
        return fallback_slug
    cleaned = raw_title.strip()
    cleaned = re.sub(r"\s*\|\s*LOHASTAIWAN/[\w.-]+$", "", cleaned)
    return cleaned


def iso_to_taipei_date(iso_str: str) -> str:
    if not iso_str:
        return ""
    dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00")).astimezone(TAIPEI_TZ)
    return dt.strftime("%Y-%m-%d")


def iso_to_dt(iso_str: str) -> datetime | None:
    if not iso_str:
        return None
    return datetime.fromisoformat(iso_str.replace("Z", "+00:00"))


def classify_theme(text_blob: str) -> str:
    low = text_blob.lower()
    for theme_id, kws in THEME_KEYWORDS:
        if any(kw in low for kw in kws):
            return theme_id
    return "general"


def classify_nature(text_blob: str, has_schedule: bool) -> str:
    if has_schedule:
        return "automated-intel"
    low = text_blob.lower()
    for nature_id, kws in NATURE_KEYWORDS:
        if any(kw in low for kw in kws):
            return nature_id
    return "interactive-learning"


def compute_status(
    *,
    now_utc: datetime,
    pushed_iso: str,
    has_schedule: bool,
    schedule_label: str,
    open_prs: int,
    commit_count: int,
    latest_commit_msg: str,
    editing_window_days: int,
    override_status: str | None = None,
) -> tuple[str, str, int]:
    pushed_dt = iso_to_dt(pushed_iso) or now_utc
    days_ago = max(0, (now_utc - pushed_dt).days)
    updated_tpe = iso_to_taipei_date(pushed_iso)

    if override_status in ("editing", "automated", "completed"):
        if override_status == "automated":
            return "automated", f"{schedule_label or '排程自動更新'}・最後更新 {updated_tpe}", days_ago
        if override_status == "editing":
            return "editing", f"手動標記編修中・最後更新 {updated_tpe}", days_ago
        return "completed", f"已穩定完成・最後更新 {updated_tpe}", days_ago

    if has_schedule:
        return "automated", f"{schedule_label or 'GitHub Actions 排程運行'}・最後更新 {updated_tpe}", days_ago

    wip_hint = bool(re.search(r"\b(wip|draft|todo|temp)\b", latest_commit_msg or "", re.I))
    if open_prs > 0:
        return "editing", f"有 {open_prs} 個待合併 PR・最後更新 {updated_tpe}", days_ago

    if wip_hint or days_ago <= editing_window_days:
        return "editing", f"近期持續更新（{updated_tpe}）・累計 {commit_count} 次提交", days_ago

    return "completed", f"已穩定上線・累計 {commit_count} 次提交", days_ago


def build_subpages(owner: str, repo: str, base_url: str, html_files: list[str], main_title: str) -> list[dict[str, str]]:
    subpages: list[dict[str, str]] = []
    candidates = [p for p in html_files if "/" not in p and p not in IGNORE_SUBPAGE_NAMES]
    for path in candidates:
        sub_url = base_url.rstrip("/") + "/" + urllib.parse.quote(path)
        title = path
        try:
            content = fetch_repo_file_text(owner, repo, path)
            extracted_title, _ = extract_html_meta(content)
            if extracted_title:
                short_t = extracted_title.split("｜")[0].strip() if "｜" in extracted_title else extracted_title
                title = short_t if len(short_t) >= 4 else extracted_title
        except Exception:
            pass
        if len(candidates) == 1 and title.strip() == main_title.strip():
            continue
        subpages.append({"title": title, "path": path, "url": sub_url})
    return subpages


def load_overrides() -> dict[str, Any]:
    if OVERRIDES_PATH.exists():
        return json.loads(OVERRIDES_PATH.read_text(encoding="utf-8"))
    return {"editing_window_days": 14, "exclude_repos": [], "promote_interactive_hub_slugs": [], "overrides": {}}


def load_existing_sites() -> dict[str, Any] | None:
    if not OUTPUT_JSON_PATH.exists():
        return None
    try:
        return json.loads(OUTPUT_JSON_PATH.read_text(encoding="utf-8"))
    except Exception:
        return None


def load_sync_history() -> list[dict[str, Any]]:
    if not SYNC_HISTORY_PATH.exists():
        return []
    try:
        raw = json.loads(SYNC_HISTORY_PATH.read_text(encoding="utf-8"))
        return raw if isinstance(raw, list) else raw.get("entries", [])
    except Exception:
        return []


def canonical_site_view(site: dict[str, Any]) -> dict[str, Any]:
    """Return stable fields of a site for change detection (excludes volatile relative day counter)."""
    return {
        "id": site.get("id"),
        "repo": site.get("repo"),
        "name": site.get("name"),
        "summary": site.get("summary"),
        "url": site.get("url"),
        "theme_id": site.get("theme_id"),
        "nature_id": site.get("nature_id"),
        "status_id": site.get("status_id"),
        "status_reason": site.get("status_reason"),
        "created_date": site.get("created_date"),
        "updated_at": site.get("updated_at"),
        "updated_date": site.get("updated_date"),
        "http_status": site.get("http_status"),
        "html_count": site.get("html_count"),
        "commit_count": site.get("commit_count"),
        "latest_commit_message": site.get("latest_commit_message"),
        "has_schedule": site.get("has_schedule"),
        "schedule_label": site.get("schedule_label", ""),
        "schedule_times_taipei": site.get("schedule_times_taipei", []),
        "workflows": site.get("workflows", []),
        "has_hub_return": bool(site.get("has_hub_return")),
        "hub_return_policy": site.get("hub_return_policy", "teacher_only"),
        "tags": site.get("tags", []),
        "subpages": site.get("subpages", []),
    }


def compute_content_fingerprint(payload: dict[str, Any]) -> str:
    """Deterministic SHA-256 fingerprint of substantive catalog data (ignores timestamps & days_since_update)."""
    stable = {
        "sites": [canonical_site_view(s) for s in sorted(payload.get("sites", []), key=lambda x: x.get("id", ""))],
        "excluded_repos": sorted(payload.get("excluded_repos", []), key=lambda x: x.get("repo", "")),
        "themes": payload.get("themes", []),
        "natures": payload.get("natures", []),
    }
    blob = json.dumps(stable, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def compute_catalog_diff(previous: dict[str, Any] | None, current: dict[str, Any]) -> dict[str, Any]:
    """Compare previous and current site catalogs and return structured change summary."""
    prev_sites = {s["id"]: s for s in (previous or {}).get("sites", [])}
    curr_sites = {s["id"]: s for s in current.get("sites", [])}

    added: list[dict[str, str]] = []
    removed: list[dict[str, str]] = []
    updated: list[dict[str, str]] = []
    status_changed: list[dict[str, str]] = []

    for sid, s in curr_sites.items():
        if sid not in prev_sites:
            added.append({"id": sid, "name": s["name"], "url": s["url"]})
            continue
        p = prev_sites[sid]
        if p.get("status_id") != s.get("status_id"):
            status_changed.append(
                {
                    "id": sid,
                    "name": s["name"],
                    "from": p.get("status_label", p.get("status_id", "")),
                    "to": s.get("status_label", s.get("status_id", "")),
                }
            )
        if canonical_site_view(p) != canonical_site_view(s):
            updated.append(
                {
                    "id": sid,
                    "name": s["name"],
                    "updated_date": s.get("updated_date", ""),
                    "commit_message": s.get("latest_commit_message", ""),
                }
            )

    for sid, p in prev_sites.items():
        if sid not in curr_sites:
            removed.append({"id": sid, "name": p.get("name", sid)})

    prev_fp = compute_content_fingerprint(previous) if previous else ""
    curr_fp = compute_content_fingerprint(current)
    has_changes = (previous is None) or (prev_fp != curr_fp)

    return {
        "has_changes": has_changes,
        "previous_fingerprint": prev_fp[:12],
        "current_fingerprint": curr_fp[:12],
        "added": added,
        "updated": updated,
        "status_changed": status_changed,
        "removed": removed,
    }


def record_sync_history(
    history: list[dict[str, Any]],
    entry: dict[str, Any],
    *,
    strict_no_duplicate_slot: bool = False,
) -> list[dict[str, Any]]:
    """
    Insert a dual-slot sync history record with strict (date, slot) deduplication.
    - When strict_no_duplicate_slot=True, raises ValueError if (date, slot) already exists.
    - Otherwise updates the existing (date, slot) entry cleanly (idempotent manual re-runs).
    """
    key = (entry["date"], entry["slot"])
    out: list[dict[str, Any]] = []
    replaced = False
    for item in history:
        if (item.get("date"), item.get("slot")) == key:
            if strict_no_duplicate_slot:
                raise ValueError(f"Duplicate sync slot entry detected: {entry['id']} ({key[0]} {key[1]})")
            out.append(entry)
            replaced = True
        else:
            out.append(item)
    if not replaced:
        out.insert(0, entry)
    out.sort(key=lambda x: (x.get("date", ""), 1 if x.get("slot") == "pm" else 0), reverse=True)
    return out[:MAX_HISTORY_ENTRIES]


def scan_all_sites(owner: str, *, requested_slot: str = "auto") -> dict[str, Any]:
    cfg = load_overrides()
    editing_window = int(cfg.get("editing_window_days", 14))
    exclude_repos = set(cfg.get("exclude_repos", []))
    promote_slugs = set(cfg.get("promote_interactive_hub_slugs", []))
    overrides: dict[str, dict[str, Any]] = cfg.get("overrides", {})

    now_utc = datetime.now(timezone.utc)
    now_tpe = now_utc.astimezone(TAIPEI_TZ)
    slot_info = resolve_slot(now_tpe, requested_slot)

    repos = fetch_all_repos(owner)
    sites: list[dict[str, Any]] = []
    excluded: list[dict[str, str]] = []

    theme_map = {t["id"]: t["label"] for t in THEMES}
    nature_map = {n["id"]: n["label"] for n in NATURES}
    status_map = {s["id"]: s["label"] for s in STATUSES}

    for r in repos:
        name = r.get("name", "")
        if name in exclude_repos:
            excluded.append({"repo": name, "reason": "總站本身（不重複列出）"})
            continue
        if r.get("fork"):
            excluded.append({"repo": name, "reason": "第三方 Fork 專案"})
            continue
        if r.get("archived"):
            excluded.append({"repo": name, "reason": "已封存專案"})
            continue

        branch = r.get("default_branch") or "main"
        has_pages = bool(r.get("has_pages"))
        homepage = (r.get("homepage") or "").strip()

        live_url = ""
        if has_pages:
            if homepage.startswith("https://") and "github.com" not in homepage:
                live_url = homepage if homepage.endswith("/") else homepage + "/"
            else:
                live_url = f"https://{owner.lower()}.github.io/{name}/"
        elif homepage.startswith("https://") and not any(d in homepage for d in ("github.com", "discord.gg")):
            live_url = homepage

        if not live_url:
            excluded.append({"repo": name, "reason": "尚未啟用 GitHub Pages 或公開網頁網址"})
            continue

        html_files = fetch_html_files(owner, name, branch)
        probe = probe_live_url(live_url)

        if not html_files and not probe["ok"]:
            excluded.append({"repo": name, "reason": "無 HTML 檔案且公開網址無法連線"})
            continue
        if not probe["ok"]:
            excluded.append({"repo": name, "reason": f"公開網址回應異常 (HTTP {probe['status']})"})
            continue

        commit_stats = fetch_commit_stats(owner, name, branch)
        wf_info = fetch_workflow_automation(owner, name)
        open_prs = fetch_open_pr_count(owner, name)

        repo_desc = (r.get("description") or "").strip()
        if is_garbled(repo_desc):
            repo_desc = ""

        ov = overrides.get(name, {})
        raw_title = probe["title"] or repo_desc or name
        display_name = ov.get("display_name") or clean_title(raw_title, name)
        summary = ov.get("summary") or probe["description"] or repo_desc or f"{display_name}（公開發佈於 GitHub Pages）"

        blob = " ".join([name, display_name, summary, repo_desc, " ".join(r.get("topics") or [])])
        theme_id = ov.get("theme_id") or classify_theme(blob)
        nature_id = ov.get("nature_id") or classify_nature(blob, wf_info["has_schedule"])

        local_auto_hint = bool(re.search(r"每日\s*\d{1,2}:\d{2}\s*自動", repo_desc + " " + summary))
        effective_schedule = wf_info["has_schedule"] or local_auto_hint
        effective_schedule_label = wf_info["schedule_label"]
        if not effective_schedule_label and local_auto_hint:
            m_t = re.search(r"每日\s*(\d{1,2}:\d{2})", repo_desc + " " + summary)
            effective_schedule_label = f"每日 {m_t.group(1)} 自動同步" if m_t else "每日自動同步"

        created_iso = r.get("created_at") or ""
        pushed_iso = commit_stats["latest_date"] or r.get("pushed_at") or r.get("updated_at") or ""

        status_id, status_reason, days_ago = compute_status(
            now_utc=now_utc,
            pushed_iso=pushed_iso,
            has_schedule=effective_schedule,
            schedule_label=effective_schedule_label,
            open_prs=open_prs,
            commit_count=commit_stats["count"],
            latest_commit_msg=commit_stats["latest_message"],
            editing_window_days=editing_window,
            override_status=ov.get("status_id"),
        )

        subpages = build_subpages(owner, name, live_url, html_files, display_name)

        hub_promoted_entries: list[dict[str, Any]] = []
        if name == "interactive-hub":
            try:
                pages_json = json.loads(fetch_repo_file_text(owner, name, "pages.json"))
                for page in pages_json.get("pages", []):
                    slug = page.get("slug", "")
                    rel_path = page.get("path", "")
                    if not slug or not rel_path:
                        continue
                    page_dir = rel_path[:-10] if rel_path.endswith("index.html") else rel_path
                    page_url = live_url.rstrip("/") + "/" + page_dir.lstrip("/")
                    page_title = page.get("title") or slug
                    if slug in promote_slugs:
                        sub_probe = probe_live_url(page_url)
                        if sub_probe["ok"]:
                            sub_ov = overrides.get(f"interactive-hub/{slug}", {})
                            page_date = page.get("date") or iso_to_taipei_date(pushed_iso)
                            sub_iso = f"{page_date}T12:00:00+08:00"
                            sub_status_id, sub_status_reason, sub_days_ago = compute_status(
                                now_utc=now_utc,
                                pushed_iso=sub_iso,
                                has_schedule=False,
                                schedule_label="",
                                open_prs=0,
                                commit_count=commit_stats["count"],
                                latest_commit_msg=commit_stats["latest_message"],
                                editing_window_days=editing_window,
                                override_status=sub_ov.get("status_id"),
                            )
                            sub_blob = " ".join([slug, page_title, page.get("summary", ""), page.get("category", "")])
                            sub_theme = sub_ov.get("theme_id") or classify_theme(sub_blob)
                            sub_nature = sub_ov.get("nature_id") or classify_nature(sub_blob, False)
                            hub_promoted_entries.append(
                                {
                                    "id": f"interactive-hub--{slug}",
                                    "repo": f"interactive-hub / {slug}",
                                    "parent_repo": "interactive-hub",
                                    "name": sub_ov.get("display_name") or page_title,
                                    "summary": sub_ov.get("summary") or page.get("summary") or "",
                                    "url": page_url,
                                    "repo_url": f"https://github.com/{owner}/interactive-hub/tree/{branch}/{page_dir.rstrip('/')}",
                                    "theme_id": sub_theme,
                                    "theme_label": theme_map.get(sub_theme, "其他數位作品"),
                                    "nature_id": sub_nature,
                                    "nature_label": nature_map.get(sub_nature, "互動教學與電子書"),
                                    "status_id": sub_status_id,
                                    "status_label": status_map[sub_status_id],
                                    "status_reason": sub_status_reason,
                                    "created_at": sub_iso,
                                    "created_date": page_date,
                                    "updated_at": sub_iso,
                                    "updated_date": page_date,
                                    "days_since_update": sub_days_ago,
                                    "http_status": sub_probe["status"],
                                    "has_hub_return": bool(sub_probe.get("has_hub_return")),
                                    "hub_return_policy": "personal" if "interactive-hub" in PERSONAL_ONLY_REPOS else "teacher_only",
                                    "html_count": 1,
                                    "commit_count": commit_stats["count"],
                                    "latest_commit_message": f"收錄於 interactive-hub（{page.get('category', '互動網頁')}）",
                                    "language": "HTML",
                                    "has_schedule": False,
                                    "schedule_label": "",
                                    "schedule_times_taipei": [],
                                    "workflows": [],
                                    "tags": sub_ov.get("tags") or page.get("tags") or [],
                                    "subpages": [],
                                    "is_subsite": True,
                                }
                            )
                    else:
                        subpages.append({"title": page_title, "path": rel_path, "url": page_url})
            except Exception:
                pass

        sites.append(
            {
                "id": name,
                "repo": name,
                "parent_repo": None,
                "name": display_name,
                "summary": summary,
                "url": live_url,
                "repo_url": r.get("html_url") or f"https://github.com/{owner}/{name}",
                "theme_id": theme_id,
                "theme_label": theme_map.get(theme_id, "其他數位作品"),
                "nature_id": nature_id,
                "nature_label": nature_map.get(nature_id, "互動教學與電子書"),
                "status_id": status_id,
                "status_label": status_map[status_id],
                "status_reason": status_reason,
                "created_at": created_iso,
                "created_date": iso_to_taipei_date(created_iso),
                "updated_at": pushed_iso,
                "updated_date": iso_to_taipei_date(pushed_iso),
                "days_since_update": days_ago,
                "http_status": probe["status"],
                "has_hub_return": bool(probe.get("has_hub_return")),
                "hub_return_policy": "personal" if name in PERSONAL_ONLY_REPOS else "teacher_only",
                "html_count": max(1, len(html_files)),
                "commit_count": commit_stats["count"],
                "latest_commit_message": commit_stats["latest_message"],
                "language": r.get("language") or "HTML",
                "has_schedule": effective_schedule,
                "schedule_label": effective_schedule_label,
                "schedule_times_taipei": wf_info["schedule_times_taipei"],
                "workflows": wf_info["workflow_names"],
                "tags": ov.get("tags") or (r.get("topics") or [])[:4],
                "subpages": subpages,
                "is_subsite": False,
            }
        )
        sites.extend(hub_promoted_entries)

    sites.sort(key=lambda s: (s["updated_date"], s["created_date"], s["name"]), reverse=True)

    total_html_pages = sum(s["html_count"] for s in sites if not s["is_subsite"])
    status_counts = {
        "editing": sum(1 for s in sites if s["status_id"] == "editing"),
        "automated": sum(1 for s in sites if s["status_id"] == "automated"),
        "completed": sum(1 for s in sites if s["status_id"] == "completed"),
    }
    theme_counts = {t["id"]: sum(1 for s in sites if s["theme_id"] == t["id"]) for t in THEMES}
    nature_counts = {n["id"]: sum(1 for s in sites if s["nature_id"] == n["id"]) for n in NATURES}
    hub_return_count = sum(1 for s in sites if s.get("has_hub_return"))
    missing_hub_return = [s["id"] for s in sites if not s.get("has_hub_return")]

    payload: dict[str, Any] = {
        "owner": owner,
        "portal_url": f"https://{owner.lower()}.github.io/",
        "sync_id": slot_info["sync_id"],
        "sync_date": slot_info["date"],
        "sync_slot": slot_info["slot"],
        "sync_slot_label": slot_info["label"],
        "sync_schedule_display": "每日 08:30 晨間 & 15:30 午後（台北時間）",
        "generated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generated_at_taipei": now_tpe.strftime("%Y-%m-%d %H:%M"),
        "editing_window_days": editing_window,
        "stats": {
            "total_scanned_repos": len(repos),
            "published_sites": len(sites),
            "published_repos": sum(1 for s in sites if not s["is_subsite"]),
            "total_html_files": total_html_pages,
            "hub_return_count": hub_return_count,
            "missing_hub_return": missing_hub_return,
            "by_status": status_counts,
            "by_theme": theme_counts,
            "by_nature": nature_counts,
        },
        "themes": [t for t in THEMES if theme_counts.get(t["id"], 0) > 0],
        "natures": [n for n in NATURES if nature_counts.get(n["id"], 0) > 0],
        "statuses": STATUSES,
        "sites": sites,
        "excluded_repos": excluded,
    }
    payload["content_fingerprint"] = compute_content_fingerprint(payload)
    return payload


def render_daily_progress_report(payload: dict[str, Any], diff: dict[str, Any]) -> str:
    st = payload["stats"]
    lines = [
        f"## LOHASTAIWAN 每日網站健檢與進度回報（`{payload['sync_id']}` · {payload['sync_slot_label']}）",
        "",
        f"- **巡檢時間（台北）**：`{payload['generated_at_taipei']}`",
        f"- **整合總站**：{payload['portal_url']}",
        f"- **公開網站健康度**：**{st['published_sites']} / {st['published_sites']}** 全部 `HTTP 200` 正常上線（涵蓋 **{st['total_html_files']}** 份 HTML）",
        f"- **狀態分佈**：近期編修中 **{st['by_status']['editing']}** ｜ 每日自動運行 **{st['by_status']['automated']}** ｜ 已穩定完成 **{st['by_status']['completed']}**",
        f"- **返回總覽按鈕覆蓋**：**{st['hub_return_count']} / {st['published_sites']}** 站已嵌入 `hub-return.js`",
        "",
        "### 本次巡檢異動摘要",
        "",
    ]

    if not diff["has_changes"]:
        lines.append("- 無新增或實質變動（內容指紋不變，已略過空時間戳 Commit）。")
    else:
        if diff["added"]:
            lines.append("- **新增公開網站**：" + "、".join(f"[{x['name']}]({x['url']})" for x in diff["added"]))
        if diff["updated"]:
            lines.append("- **偵測到更新**：" + "、".join(f"`{x['id']}` ({x['updated_date']})" for x in diff["updated"][:10]))
        if diff["status_changed"]:
            lines.append("- **狀態切換**：" + "、".join(f"`{x['id']}` {x['from']} → {x['to']}" for x in diff["status_changed"]))
        if diff["removed"]:
            lines.append("- **下線或移除**：" + "、".join(f"`{x['id']}`" for x in diff["removed"]))

    editing_sites = [s for s in payload["sites"] if s["status_id"] == "editing"]
    auto_sites = [s for s in payload["sites"] if s["status_id"] == "automated"]

    if editing_sites:
        lines.extend(["", "### 近期編修中網站", ""])
        for s in editing_sites:
            lines.append(f"- [{s['name']}]({s['url']}) — 最後更新 `{s['updated_date']}`（{s['latest_commit_message'][:56]}）")

    if auto_sites:
        lines.extend(["", "### 每日自動運行網站", ""])
        for s in auto_sites:
            lines.append(f"- [{s['name']}]({s['url']}) — `{s.get('schedule_label') or '每日排程'}` · 最後更新 `{s['updated_date']}`")

    missing = st.get("missing_hub_return") or []
    if missing:
        lines.extend(
            [
                "",
                f"### 尚未偵測到返回總覽按鈕（{len(missing)} 站）",
                "",
                "- " + "、".join(f"`{m}`" for m in missing),
            ]
        )

    lines.append("")
    return "\n".join(lines)


def render_readme(payload: dict[str, Any], history: list[dict[str, Any]]) -> str:
    stats = payload["stats"]
    lines = [
        "# LOHASTAIWAN 數位作品與公開網頁總覽",
        "",
        f"> **線上總站**：[{payload['portal_url']}]({payload['portal_url']})  ",
        f"> **最後實質同步（台北時間）**：`{payload['generated_at_taipei']}`（`{payload['sync_id']}` · {payload['sync_slot_label']}）  ",
        "> **雙時段自動排程**：GitHub Actions 每日 **`08:30 晨間`** 與 **`15:30 午後`（Asia/Taipei）** 自動掃描全帳號公開 HTML 專案並產出進度回報，僅在偵測到實質變動時提交更新（零空時間戳 Commit）。",
        "",
        "## 總覽統計",
        "",
        f"- 掃描倉庫總數：**{stats['total_scanned_repos']}** 個",
        f"- 公開發佈網站：**{stats['published_sites']}** 個（涵蓋 **{stats['total_html_files']}** 份 HTML 頁面）",
        f"- 狀態分佈：編修中 **{stats['by_status']['editing']}** ｜ 每日自動運行 **{stats['by_status']['automated']}** ｜ 已穩定完成 **{stats['by_status']['completed']}**",
        f"- 返回總覽按鈕覆蓋：**{stats.get('hub_return_count', 0)} / {stats['published_sites']}** 站",
        "",
        "## 公開網頁分類目錄",
        "",
    ]
    for theme in payload["themes"]:
        group = [s for s in payload["sites"] if s["theme_id"] == theme["id"]]
        if not group:
            continue
        lines.append(f"### {theme['index']}. {theme['label']}（{len(group)}）")
        lines.append("")
        lines.append("| 網站名稱 | 性質 | 狀態 | 建立日期 | 最後更新 | 公開網址 |")
        lines.append("| :--- | :--- | :--- | :---: | :---: | :--- |")
        for s in group:
            lines.append(
                f"| **{s['name']}** | {s['nature_label']} | {s['status_label']} | `{s['created_date']}` | `{s['updated_date']}` | [開啟網站]({s['url']}) |"
            )
        lines.append("")

    if history:
        lines.append("## 近期雙時段同步異動紀錄")
        lines.append("")
        lines.append("| 同步期次 | 台北時間 | 公開網站數 | 異動摘要 |")
        lines.append("| :--- | :---: | :---: | :--- |")
        for item in history[:10]:
            ch = item.get("changes", {})
            parts = []
            if ch.get("added"):
                parts.append(f"新增 {len(ch['added'])} 站")
            if ch.get("updated"):
                parts.append(f"更新 {len(ch['updated'])} 站")
            if ch.get("status_changed"):
                parts.append(f"狀態變更 {len(ch['status_changed'])} 站")
            if ch.get("removed"):
                parts.append(f"移除 {len(ch['removed'])} 站")
            summary_txt = "、".join(parts) if parts else "基準同步"
            lines.append(
                f"| `{item.get('id')}`（{item.get('slot_label', '')}） | `{item.get('synced_at_taipei', '')}` | {item.get('published_sites', '')} | {summary_txt} |"
            )
        lines.append("")

    lines.extend(
        [
            "---",
            "",
            "## 自動化維護與每日進度回報機制",
            "",
            "1. **GitHub Actions 雙時段排程與每日回報**：`.github/workflows/daily-sync-sites.yml` 於每日台北時間 `08:30`（晨間版）與 `15:30`（午後版）自動執行 `python3 scripts/scan_published_sites.py`，檢查所有網站健康狀態、更新日期與返回按鈕覆蓋率，寫入 Job Summary 並每日更新進度回報 Issue；無實質異動時絕不產生空時間戳 Commit。",
            "2. **跨站共用返回總覽元件**：`hub-return.js` 提供 Shadow DOM 隔離的極簡浮動返回按鈕，新專案僅需在 `</body>` 前加入 `<script src=\"https://lohastaiwan.github.io/hub-return.js\" defer></script>` 或執行 `python3 scripts/sync_hub_return.py` 即可自動補齊。",
            "3. **客製化覆寫**：如需手動指定網站顯示名稱、主題分類或鎖定「已完成／編修中」狀態，可直接編輯 `data/overrides.json`。",
            "",
        ]
    )
    return "\n".join(lines)


def validate_payload(payload: dict[str, Any], history: list[dict[str, Any]] | None = None) -> list[str]:
    errors: list[str] = []
    sites = payload.get("sites", [])
    if not isinstance(sites, list) or not sites:
        errors.append("sites list is empty")
        return errors

    if payload.get("sync_slot") not in ("am", "pm"):
        errors.append(f"Invalid sync_slot: {payload.get('sync_slot')}")
    if not re.match(r"^\d{4}-\d{2}-\d{2}-(am|pm)$", payload.get("sync_id", "")):
        errors.append(f"Invalid sync_id: {payload.get('sync_id')}")

    seen_urls: set[str] = set()
    seen_ids: set[str] = set()
    date_re = re.compile(r"^\d{4}-\d{2}-\d{2}$")

    for s in sites:
        sid = s.get("id", "")
        url = s.get("url", "")
        if not sid or sid in seen_ids:
            errors.append(f"Invalid or duplicate id: {sid}")
        seen_ids.add(sid)
        if not url.startswith("https://") or url in seen_urls:
            errors.append(f"Invalid or duplicate url: {url}")
        seen_urls.add(url)
        if not s.get("name"):
            errors.append(f"Missing name for {sid}")
        if not date_re.match(s.get("created_date", "")):
            errors.append(f"Invalid created_date for {sid}: {s.get('created_date')}")
        if not date_re.match(s.get("updated_date", "")):
            errors.append(f"Invalid updated_date for {sid}: {s.get('updated_date')}")
        if s.get("status_id") not in ("editing", "automated", "completed"):
            errors.append(f"Invalid status_id for {sid}: {s.get('status_id')}")

    if history is not None:
        seen_slots: set[tuple[str, str]] = set()
        for h in history:
            key = (h.get("date", ""), h.get("slot", ""))
            if not date_re.match(key[0]) or key[1] not in ("am", "pm"):
                errors.append(f"Invalid history entry key: {key}")
            elif key in seen_slots:
                errors.append(f"Duplicate (date, slot) in sync_history: {key}")
            seen_slots.add(key)

    return errors


def build_daily_report_data(payload: dict[str, Any], diff: dict[str, Any]) -> dict[str, Any]:
    st = payload["stats"]
    return {
        "sync_id": payload["sync_id"],
        "sync_slot": payload["sync_slot"],
        "sync_slot_label": payload["sync_slot_label"],
        "synced_at_taipei": payload["generated_at_taipei"],
        "schedule_display": payload.get("sync_schedule_display", "每日 08:30 晨間 & 15:30 午後（台北時間）"),
        "health": {
            "online": st["published_sites"],
            "total": st["published_sites"],
            "all_ok": True,
            "total_html_files": st["total_html_files"],
            "hub_return_count": st.get("hub_return_count", 0),
            "missing_hub_return": st.get("missing_hub_return", []),
        },
        "diff": {
            "has_changes": diff["has_changes"],
            "added": diff["added"],
            "updated": diff["updated"][:12],
            "status_changed": diff["status_changed"],
            "removed": diff["removed"],
        },
        "editing_sites": [
            {
                "id": s["id"],
                "name": s["name"],
                "url": s["url"],
                "updated_date": s["updated_date"],
                "latest_commit_message": s["latest_commit_message"],
            }
            for s in payload["sites"]
            if s["status_id"] == "editing"
        ],
        "automated_sites": [
            {
                "id": s["id"],
                "name": s["name"],
                "url": s["url"],
                "updated_date": s["updated_date"],
                "schedule_label": s.get("schedule_label") or "每日排程",
            }
            for s in payload["sites"]
            if s["status_id"] == "automated"
        ],
        "completed_count": st["by_status"]["completed"],
        "issue_url": f"https://github.com/{payload['owner']}/{payload['owner']}.github.io/issues/1",
        "actions_url": f"https://github.com/{payload['owner']}/{payload['owner']}.github.io/actions",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Scan LOHASTAIWAN published HTML sites (dual-slot 08:30 & 15:30).")
    parser.add_argument("--owner", default=OWNER, help="GitHub username to scan")
    parser.add_argument("--slot", default=os.environ.get("TARGET_SLOT", "auto"), choices=["auto", "am", "pm"], help="Sync time slot")
    parser.add_argument("--dry-run", action="store_true", help="Scan and validate without writing files")
    parser.add_argument("--force", action="store_true", help="Write output files even if no substantive catalog diff")
    parser.add_argument("--report-out", default="", help="Optional path to write Markdown daily progress report")
    parser.add_argument("--self-test", action="store_true", help="Validate existing data/sites.json and data/sync_history.json")
    args = parser.parse_args()

    if args.self_test:
        if not OUTPUT_JSON_PATH.exists():
            print("ERROR: data/sites.json does not exist.", file=sys.stderr)
            return 1
        data = json.loads(OUTPUT_JSON_PATH.read_text(encoding="utf-8"))
        history = load_sync_history()
        errs = validate_payload(data, history)
        if errs:
            print("SELF-TEST FAILED:", *errs, sep="\n  - ", file=sys.stderr)
            return 1
        print(
            f"SELF-TEST PASSED: {len(data['sites'])} published sites, "
            f"{len(history)} sync history entries verified (latest={data.get('sync_id')})."
        )
        return 0

    previous = load_existing_sites()
    history = load_sync_history()
    payload = scan_all_sites(args.owner, requested_slot=args.slot)
    diff = compute_catalog_diff(previous, payload)

    errs = validate_payload(payload, history)
    if errs:
        print("VALIDATION FAILED:", *errs, sep="\n  - ", file=sys.stderr)
        return 1

    report_md = render_daily_progress_report(payload, diff)
    if args.report_out:
        out_p = Path(args.report_out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(report_md, encoding="utf-8")

    step_summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if step_summary:
        try:
            with open(step_summary, "a", encoding="utf-8") as sf:
                sf.write(report_md + "\n")
        except Exception:
            pass

    if args.dry_run:
        print(
            json.dumps(
                {
                    "sync_id": payload["sync_id"],
                    "sync_slot_label": payload["sync_slot_label"],
                    "has_changes": diff["has_changes"],
                    "stats": payload["stats"],
                    "diff": diff,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    if not diff["has_changes"] and not args.force and SYNC_HISTORY_PATH.exists():
        print(
            f"NO CHANGES DETECTED ({payload['sync_id']} · {payload['generated_at_taipei']} Taipei): "
            f"fingerprint={diff['current_fingerprint']} unchanged — skipped writing to avoid empty timestamp commit."
        )
        return 0

    history_entry = {
        "id": payload["sync_id"],
        "date": payload["sync_date"],
        "slot": payload["sync_slot"],
        "slot_label": payload["sync_slot_label"],
        "synced_at_taipei": payload["generated_at_taipei"],
        "published_sites": payload["stats"]["published_sites"],
        "total_html_files": payload["stats"]["total_html_files"],
        "hub_return_count": payload["stats"].get("hub_return_count", 0),
        "fingerprint": diff["current_fingerprint"],
        "changes": {
            "added": diff["added"],
            "updated": diff["updated"][:10],
            "status_changed": diff["status_changed"],
            "removed": diff["removed"],
        },
    }
    updated_history = record_sync_history(history, history_entry, strict_no_duplicate_slot=False)
    payload["recent_syncs"] = updated_history[:12]
    payload["daily_report"] = build_daily_report_data(payload, diff)

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_JSON_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    SYNC_HISTORY_PATH.write_text(
        json.dumps({"updated_at_taipei": payload["generated_at_taipei"], "entries": updated_history}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    README_PATH.write_text(render_readme(payload, updated_history), encoding="utf-8")

    st = payload["stats"]
    print(
        f"SYNC OK ({payload['sync_id']} · {payload['generated_at_taipei']} Taipei): "
        f"{st['published_sites']} published sites / {st['total_html_files']} HTML files "
        f"(editing={st['by_status']['editing']}, automated={st['by_status']['automated']}, completed={st['by_status']['completed']}, "
        f"hub_return={st['hub_return_count']}/{st['published_sites']}) "
        f"| diff: +{len(diff['added'])} ~{len(diff['updated'])} -{len(diff['removed'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
