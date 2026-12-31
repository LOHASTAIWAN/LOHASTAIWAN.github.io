#!/usr/bin/env python3
"""
Full-Network & Per-Site Keyword Search Index Builder for LOHASTAIWAN Portal.

Builds data/search_index.json by extracting clean, readable text, headings,
subpage titles, and structured JSON/JS dataset content across ALL published
LOHASTAIWAN websites — while strictly excluding PII, auth, and encrypted files.

Zero external dependencies (Python 3.10+ standard library only).
"""

from __future__ import annotations

import base64
import hashlib
import html
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

OWNER = os.environ.get("SCAN_OWNER", "LOHASTAIWAN")
ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
SITES_JSON_PATH = DATA_DIR / "sites.json"
SEARCH_INDEX_PATH = DATA_DIR / "search_index.json"
TAIPEI_TZ = timezone(timedelta(hours=8))

# Strictly blocked filename patterns (PII, auth, encrypted archives, backend workers)
BLOCKED_PATH_PATTERNS = (
    "students",
    "auth",
    ".enc.",
    "privacy_filter",
    "teacher-records",
    "worker.js",
    "cf-worker/",
    "node_modules/",
    ".git/",
    "package-lock",
    "sync-config",
    "wrangler",
    "vendor/",
)

# Whitelisted data JS/TS files per repo that hold educational/product content
JS_DATA_PATTERNS = (
    re.compile(r"^data(-[a-z0-9]+)?\.js$", re.I),
    re.compile(r"^(sheets|worksheets|anime)-data\.js$", re.I),
    re.compile(r"^worksheets_data\.js$", re.I),
    re.compile(r"^src/data/.*\.(ts|js|json)$", re.I),
)

MAX_HTML_TEXT_CHARS = 5500
MAX_JS_TEXT_CHARS = 6500
MAX_JSON_TEXT_CHARS = 6500


def _has_gh() -> bool:
    return shutil.which("gh") is not None


def _get_token() -> str:
    return os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""


def github_get_json(path: str) -> Any:
    clean = path.lstrip("/")
    token = _get_token()
    if token or not _has_gh():
        url = f"https://api.github.com/{clean}"
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "LOHASTAIWAN-Search-Indexer/1.0",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    raw = subprocess.check_output(["gh", "api", clean], stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")
    return json.loads(raw)


def fetch_file_text(owner: str, repo: str, path: str, branch: str = "main") -> str:
    enc = urllib.parse.quote(path, safe="/")
    data = github_get_json(f"repos/{owner}/{repo}/contents/{enc}?ref={urllib.parse.quote(branch)}")
    if isinstance(data, dict) and data.get("content"):
        return base64.b64decode(data["content"]).decode("utf-8", errors="replace")
    # Fallback for large files (>1MB) via download_url
    dl = data.get("download_url") if isinstance(data, dict) else None
    if dl:
        req = urllib.request.Request(dl, headers={"User-Agent": "LOHASTAIWAN-Search-Indexer/1.0"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.read(512000).decode("utf-8", errors="replace")
    return ""


def is_blocked_path(path: str) -> bool:
    low = path.lower()
    return any(tok in low for tok in BLOCKED_PATH_PATTERNS)


def clean_whitespace(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def extract_html_content(raw_html: str) -> tuple[str, list[str], str]:
    """Extract (title, headings, clean body text) from HTML without script/style/svg noise."""
    title = ""
    m_t = re.search(r"<title[^>]*>(.*?)</title>", raw_html, re.S | re.I)
    if m_t:
        title = clean_whitespace(html.unescape(re.sub(r"<[^>]+>", " ", m_t.group(1))))

    stripped = re.sub(r"<!--.*?-->", " ", raw_html, flags=re.S)
    stripped = re.sub(r"<(script|style|svg|noscript|template)\b[^>]*>.*?</\1>", " ", stripped, flags=re.S | re.I)

    headings: list[str] = []
    seen_h: set[str] = set()
    for m in re.finditer(r"<h[1-4]\b[^>]*>(.*?)</h[1-4]>", stripped, flags=re.S | re.I):
        h = clean_whitespace(html.unescape(re.sub(r"<[^>]+>", " ", m.group(1))))
        if 2 <= len(h) <= 120 and h not in seen_h:
            seen_h.add(h)
            headings.append(h)

    body_match = re.search(r"<body\b[^>]*>(.*?)</body>", stripped, flags=re.S | re.I)
    body_src = body_match.group(1) if body_match else stripped
    text = re.sub(r"<[^>]+>", " ", body_src)
    text = clean_whitespace(html.unescape(text))
    return title, headings[:25], text[:MAX_HTML_TEXT_CHARS]


def is_meaningful_prose(s: str) -> bool:
    """Filter out code tokens, URLs, CSS, colors, and short noise from JS/TS string literals."""
    s = s.strip()
    if len(s) < 3 or len(s) > 400:
        return False
    if re.match(r"^(https?://|data:|rgba?\(|#[0-9a-f]{3,8}$|[./@][\w/.-]+$)", s, re.I):
        return False
    if re.match(r"^[a-z0-9_.:/-]+$", s, re.I) and " " not in s and len(s) < 20:
        return False
    # Reject CSS/HTML/JS syntax fragments & Tailwind utility class lists
    if sum(s.count(ch) for ch in "{};<>=") >= 4:
        return False
    if re.search(r"\b(flex|grid|inline-flex|items-|justify-|gap-|space-|rounded-|border-|bg-|text-|px-|py-|pt-|pb-|pl-|pr-|mt-|mb-|ml-|mr-|w-|h-|min-w-|max-w-|font-|tracking-|leading-|shadow-|transition|overflow-|hover:|dark:)", s) and not re.search(r"[\u4e00-\u9fff]", s):
        return False
    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", s))
    has_words = bool(re.search(r"[A-Za-z]{3,}\s+[A-Za-z]{2,}", s))
    has_ticker = bool(re.search(r"\b(NVDA|TSM|TSMC|AAPL|MSFT|AMZN|GOOGL|META|JPM|BRK|AI|RAG|LLM|MCP|SSO|ETF|YTM|FED|CPI|HBM|CoWoS)\b", s))
    return has_cjk or has_words or has_ticker


def extract_js_prose(raw_js: str, limit: int = MAX_JS_TEXT_CHARS) -> tuple[list[str], str]:
    """Extract clean human-readable titles and prose strings from JS/TS data files."""
    # Remove single-line and block comments cleanly? Keep string literals directly!
    strings: list[str] = []
    headings: list[str] = []
    seen: set[str] = set()

    # Grab quoted strings and template literals (without code expressions)
    for m in re.finditer(r'"((?:[^"\\]|\\.)*)"|\'((?:[^\'\\]|\\.)*)\'|`((?:[^`\\$]|\\.)*)`', raw_js):
        val = m.group(1) or m.group(2) or m.group(3) or ""
        val = val.replace("\\n", " ").replace("\\t", " ").replace('\\"', '"').replace("\\'", "'")
        val = clean_whitespace(html.unescape(re.sub(r"<[^>]+>", " ", val)))
        if not is_meaningful_prose(val):
            continue
        if val in seen:
            continue
        seen.add(val)
        strings.append(val)

    # Also grab explicit title/name/topic/heading fields as headings
    seen_h: set[str] = set()
    for m in re.finditer(r'(?:title|name|topic|heading|issuer|company|unit|chapter|label)\s*:\s*["\']([^"\']{2,90})["\']', raw_js):
        h = clean_whitespace(m.group(1))
        if is_meaningful_prose(h) and h not in seen_h:
            seen_h.add(h)
            headings.append(h)

    joined = " · ".join(strings)
    return headings[:30], joined[:limit]


def extract_json_strings(obj: Any, out: list[str], headings: list[str], seen: set[str], key_hint: str = "") -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            kl = str(k).lower()
            if any(bad in kl for bad in ("password", "hash", "token", "secret", "ciphertext", "iv", "salt", "email", "student_id")):
                continue
            extract_json_strings(v, out, headings, seen, kl)
    elif isinstance(obj, list):
        for item in obj:
            extract_json_strings(item, out, headings, seen, key_hint)
    elif isinstance(obj, str):
        val = clean_whitespace(html.unescape(re.sub(r"<[^>]+>", " ", obj)))
        if not is_meaningful_prose(val) or val in seen:
            return
        seen.add(val)
        if key_hint in ("title", "name", "headline", "topic", "section", "company", "country", "industry", "category") and len(val) <= 90:
            headings.append(val)
        out.append(val)


def make_doc(
    site: dict[str, Any],
    *,
    doc_suffix: str,
    kind: str,
    title: str,
    url: str,
    headings: list[str],
    text: str,
) -> dict[str, Any]:
    return {
        "id": f"{site['id']}::{doc_suffix}",
        "site_id": site["id"],
        "site_name": site["name"],
        "theme_id": site["theme_id"],
        "theme_label": site["theme_label"],
        "nature_id": site["nature_id"],
        "nature_label": site["nature_label"],
        "status_id": site["status_id"],
        "status_label": site["status_label"],
        "updated_date": site["updated_date"],
        "kind": kind,
        "title": title or site["name"],
        "url": url,
        "headings": headings[:25],
        "text": clean_whitespace(text),
    }


def index_daily_ai_agent_ideas(owner: str, site: dict[str, Any]) -> list[dict[str, Any]]:
    docs: list[dict[str, Any]] = []
    try:
        raw = fetch_file_text(owner, "daily-ai-agent-ideas", "data/editions.json", "main")
        data = json.loads(raw)
        for ed in data.get("editions", []):
            ed_id = ed.get("id") or ed.get("date") or ""
            ed_date = ed.get("date") or ""
            ed_url = f"{site['url'].rstrip('/')}/?edition={urllib.parse.quote(ed_id)}" if ed_id else site["url"]
            for idx, case in enumerate(ed.get("cases", []), 1):
                c_title = case.get("title") or case.get("headline") or f"案例 {idx}"
                country = case.get("country") or ""
                industry = case.get("industry") or ""
                org = case.get("organization") or case.get("company") or ""
                summary = case.get("summary") or case.get("one_liner") or ""
                problem = case.get("pain_point") or case.get("problem") or ""
                workflow = case.get("workflow") or case.get("solution") or ""
                if isinstance(workflow, list):
                    workflow = " ".join(str(x) for x in workflow)
                skill = case.get("skill_slug") or case.get("slug") or ""
                headings = [x for x in [country, industry, org, skill, ed_id] if x]
                body = " ".join(str(x) for x in [ed_date, country, industry, org, c_title, summary, problem, workflow, skill] if x)
                docs.append(
                    make_doc(
                        site,
                        doc_suffix=f"case-{ed_id}-{idx}",
                        kind=f"日報案例 · {ed_id}",
                        title=f"{c_title}" + (f"（{country}·{industry}）" if country or industry else ""),
                        url=ed_url,
                        headings=headings,
                        text=body[:1800],
                    )
                )
    except Exception:
        pass
    return docs


def index_finance_intel_agent(owner: str, site: dict[str, Any]) -> list[dict[str, Any]]:
    docs: list[dict[str, Any]] = []
    try:
        raw = fetch_file_text(owner, "finance-intel-agent", "data/reports.json", "main")
        data = json.loads(raw)
        reports = data.get("reports", data) if isinstance(data, dict) else data
        if isinstance(reports, list):
            for idx, rep in enumerate(reports[:20], 1):
                out: list[str] = []
                heads: list[str] = []
                extract_json_strings(rep, out, heads, set())
                r_date = rep.get("date") or rep.get("id") or f"r{idx}"
                r_title = rep.get("title") or rep.get("headline") or f"買方財經戰略晨報 {r_date}"
                docs.append(
                    make_doc(
                        site,
                        doc_suffix=f"report-{r_date}-{idx}",
                        kind=f"晨報 · {r_date}",
                        title=r_title,
                        url=site["url"],
                        headings=heads,
                        text=" · ".join(out)[:3500],
                    )
                )
    except Exception:
        pass
    try:
        raw_w = fetch_file_text(owner, "finance-intel-agent", "data/watchlist.json", "main")
        w_data = json.loads(raw_w)
        out_w: list[str] = []
        heads_w: list[str] = []
        extract_json_strings(w_data, out_w, heads_w, set())
        if out_w:
            docs.append(
                make_doc(
                    site,
                    doc_suffix="watchlist",
                    kind="追蹤清單",
                    title="美台韓科技供應鏈追蹤標的與總經指標",
                    url=site["url"],
                    headings=heads_w,
                    text=" · ".join(out_w)[:2500],
                )
            )
    except Exception:
        pass
    return docs


def index_interactive_hub_subsite(owner: str, site: dict[str, Any], slug: str) -> list[dict[str, Any]]:
    docs: list[dict[str, Any]] = []
    base = f"pages/{slug}"
    html_text = ""
    headings: list[str] = []
    try:
        raw_html = fetch_file_text(owner, "interactive-hub", f"{base}/index.html", "main")
        _, h_html, t_html = extract_html_content(raw_html)
        headings.extend(h_html)
        html_text += t_html
    except Exception:
        pass

    # Look for JSON data files under pages/<slug>/data/
    try:
        tree = github_get_json(f"repos/{owner}/interactive-hub/git/trees/main?recursive=1")
        for item in tree.get("tree", []):
            p = item.get("path", "")
            if p.startswith(f"{base}/data/") and p.endswith(".json") and not is_blocked_path(p):
                raw_j = fetch_file_text(owner, "interactive-hub", p, "main")
                j_obj = json.loads(raw_j)
                out_j: list[str] = []
                heads_j: list[str] = []
                extract_json_strings(j_obj, out_j, heads_j, set())
                headings.extend(heads_j)
                html_text = (html_text + " " + " · ".join(out_j))[:MAX_JSON_TEXT_CHARS]
    except Exception:
        pass

    docs.append(
        make_doc(
            site,
            doc_suffix="main",
            kind="專題指南",
            title=site["name"],
            url=site["url"],
            headings=list(dict.fromkeys(headings)),
            text=f"{site['summary']} {' '.join(site.get('tags', []))} {html_text}",
        )
    )
    return docs


def build_index(owner: str, sites_payload: dict[str, Any]) -> dict[str, Any]:
    now_tpe = datetime.now(timezone.utc).astimezone(TAIPEI_TZ)
    all_docs: list[dict[str, Any]] = []
    sites = sites_payload.get("sites", [])

    for site in sites:
        sid = site["id"]
        repo = site["repo"]
        base_url = site["url"].rstrip("/")

        # Promoted interactive-hub sub-sites
        if site.get("is_subsite") and site.get("parent_repo") == "interactive-hub":
            slug = sid.replace("interactive-hub--", "", 1)
            all_docs.extend(index_interactive_hub_subsite(owner, site, slug))
            continue

        # Specialized structured JSON indexers
        if repo == "daily-ai-agent-ideas":
            all_docs.append(
                make_doc(
                    site,
                    doc_suffix="home",
                    kind="網站首頁",
                    title=site["name"],
                    url=site["url"],
                    headings=site.get("tags", []),
                    text=f"{site['name']} {site['summary']} {' '.join(site.get('tags', []))} {site.get('schedule_label', '')}",
                )
            )
            all_docs.extend(index_daily_ai_agent_ideas(owner, site))
            continue

        if repo == "finance-intel-agent":
            all_docs.append(
                make_doc(
                    site,
                    doc_suffix="home",
                    kind="網站首頁",
                    title=site["name"],
                    url=site["url"],
                    headings=site.get("tags", []),
                    text=f"{site['name']} {site['summary']} {' '.join(site.get('tags', []))} {site.get('schedule_label', '')}",
                )
            )
            all_docs.extend(index_finance_intel_agent(owner, site))
            continue

        # General repository tree indexing (HTML + whitelisted JS/TS/JSON data)
        try:
            tree = github_get_json(f"repos/{owner}/{repo}/git/trees/main?recursive=1")
            blobs = [x["path"] for x in tree.get("tree", []) if x.get("type") == "blob" and not is_blocked_path(x["path"])]
        except Exception:
            blobs = []

        # Collect whitelisted JS/TS/JSON content attached to the repo main page
        extra_headings: list[str] = []
        extra_texts: list[str] = []

        for p in blobs:
            if any(rx.match(p) for rx in JS_DATA_PATTERNS):
                try:
                    raw_js = fetch_file_text(owner, repo, p, "main")
                    h_js, t_js = extract_js_prose(raw_js, limit=4500)
                    extra_headings.extend(h_js)
                    extra_texts.append(t_js)
                except Exception:
                    pass
            elif repo == "gemini-archive" and p == "data/archive.json":
                try:
                    j_obj = json.loads(fetch_file_text(owner, repo, p, "main"))
                    out_j: list[str] = []
                    heads_j: list[str] = []
                    extract_json_strings(j_obj, out_j, heads_j, set())
                    extra_headings.extend(heads_j)
                    extra_texts.append(" · ".join(out_j)[:MAX_JSON_TEXT_CHARS])
                except Exception:
                    pass
            elif repo == "gemini-chat-archive" and p == "data/manifest.json":
                try:
                    j_obj = json.loads(fetch_file_text(owner, repo, p, "main"))
                    out_j = []
                    heads_j = []
                    extract_json_strings(j_obj, out_j, heads_j, set())
                    extra_headings.extend(heads_j)
                    extra_texts.append(" · ".join(out_j)[:3000])
                except Exception:
                    pass
            elif repo == "us-ig-bond-dashboard" and p.startswith("src/components/") and p.endswith(".tsx"):
                try:
                    raw_tsx = fetch_file_text(owner, repo, p, "main")
                    h_tsx, t_tsx = extract_js_prose(raw_tsx, limit=1600)
                    extra_headings.extend(h_tsx)
                    extra_texts.append(t_tsx)
                except Exception:
                    pass

        # Index root HTML files (main + subpages)
        html_paths = sorted(p for p in blobs if p.lower().endswith(".html") and "/" not in p and p.lower() != "404.html")
        # Avoid indexing raw duplicate mirrors when identical
        if repo == "ai-market-reversal-radar" and "index.html" in html_paths and "ai-market-radar.html" in html_paths:
            html_paths.remove("ai-market-radar.html")

        indexed_main = False
        for hp in html_paths:
            is_main = hp.lower() == "index.html"
            page_url = site["url"] if is_main else f"{base_url}/{urllib.parse.quote(hp)}"
            try:
                raw_html = fetch_file_text(owner, repo, hp, "main")
                h_title, h_heads, h_text = extract_html_content(raw_html)
            except Exception:
                h_title, h_heads, h_text = "", [], ""

            if is_main:
                indexed_main = True
                combined_heads = list(dict.fromkeys(h_heads + extra_headings))
                combined_text = " ".join(
                    x for x in [site["name"], site["summary"], " ".join(site.get("tags", [])), h_text, " ".join(extra_texts)] if x
                )[:MAX_HTML_TEXT_CHARS + 3500]
                all_docs.append(
                    make_doc(
                        site,
                        doc_suffix="index",
                        kind="網站首頁",
                        title=site["name"],
                        url=page_url,
                        headings=combined_heads,
                        text=combined_text,
                    )
                )
            else:
                short_title = h_title.split("｜")[0].strip() if "｜" in h_title else (h_title or hp)
                all_docs.append(
                    make_doc(
                        site,
                        doc_suffix=hp,
                        kind="子頁面",
                        title=short_title,
                        url=page_url,
                        headings=h_heads,
                        text=f"{short_title} {h_text}"[:MAX_HTML_TEXT_CHARS],
                    )
                )

        if not indexed_main:
            all_docs.append(
                make_doc(
                    site,
                    doc_suffix="home",
                    kind="網站首頁",
                    title=site["name"],
                    url=site["url"],
                    headings=list(dict.fromkeys(extra_headings + site.get("tags", []))),
                    text=" ".join(x for x in [site["name"], site["summary"], " ".join(extra_texts)] if x)[:MAX_HTML_TEXT_CHARS],
                )
            )

    stable_blob = json.dumps(all_docs, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    fp = hashlib.sha256(stable_blob.encode("utf-8")).hexdigest()[:16]

    return {
        "version": 1,
        "generated_at_taipei": now_tpe.strftime("%Y-%m-%d %H:%M"),
        "content_fingerprint": fp,
        "total_sites": len(sites),
        "total_docs": len(all_docs),
        "docs": all_docs,
    }


def main() -> int:
    if not SITES_JSON_PATH.exists():
        print("ERROR: data/sites.json not found.", file=sys.stderr)
        return 1
    sites_payload = json.loads(SITES_JSON_PATH.read_text(encoding="utf-8"))
    index_payload = build_index(OWNER, sites_payload)

    # Zero-empty-commit guard: skip writing if search index fingerprint is identical
    if SEARCH_INDEX_PATH.exists():
        try:
            old = json.loads(SEARCH_INDEX_PATH.read_text(encoding="utf-8"))
            if old.get("content_fingerprint") == index_payload["content_fingerprint"]:
                print(
                    f"SEARCH INDEX UNCHANGED: {index_payload['total_docs']} docs across "
                    f"{index_payload['total_sites']} sites (fp={index_payload['content_fingerprint']})."
                )
                return 0
        except Exception:
            pass

    SEARCH_INDEX_PATH.write_text(json.dumps(index_payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    size_kb = SEARCH_INDEX_PATH.stat().st_size / 1024.0
    print(
        f"SEARCH INDEX BUILT: {index_payload['total_docs']} docs across "
        f"{index_payload['total_sites']} sites ({size_kb:.1f} KB, fp={index_payload['content_fingerprint']})."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
