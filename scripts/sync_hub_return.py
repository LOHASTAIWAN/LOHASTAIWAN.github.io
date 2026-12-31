#!/usr/bin/env python3
"""
Idempotent helper to inject the unified back-to-hub script
(<script src="https://lohastaiwan.github.io/hub-return.js" defer></script>)
into all published HTML files across LOHASTAIWAN repositories.

Uses `gh api` (authenticated as LOHASTAIWAN). Skips files that already include it.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import subprocess
import sys
import urllib.parse

OWNER = "LOHASTAIWAN"
TAG = '<script src="https://lohastaiwan.github.io/hub-return.js" defer></script>'
IGNORE_PREFIXES = ("node_modules/", ".git/", "vendor/", "templates/", "test/", "tests/")


def inject_file(owner: str, repo: str, path: str, branch: str, dry_run: bool = False) -> str:
    enc = urllib.parse.quote(path, safe="/")
    data = json.loads(subprocess.check_output(["gh", "api", f"repos/{owner}/{repo}/contents/{enc}?ref={branch}"]))
    sha = data["sha"]
    raw = base64.b64decode(data["content"]).decode("utf-8", errors="replace")
    if "lohastaiwan.github.io/hub-return.js" in raw:
        return "ALREADY"
    if dry_run:
        return "WOULD_ADD"
    if re.search(r"</body>", raw, re.I):
        updated = re.sub(r"</body>", f"  {TAG}\n</body>", raw, count=1, flags=re.I)
    elif re.search(r"</html>", raw, re.I):
        updated = re.sub(r"</html>", f"  {TAG}\n</html>", raw, count=1, flags=re.I)
    else:
        updated = raw + f"\n{TAG}\n"
    b64 = base64.b64encode(updated.encode("utf-8")).decode("ascii")
    payload = json.dumps(
        {
            "message": f"feat(nav): add unified back-to-hub button ({path})",
            "content": b64,
            "sha": sha,
            "branch": branch,
        }
    )
    res = subprocess.run(
        ["gh", "api", "-X", "PUT", f"repos/{owner}/{repo}/contents/{enc}", "--input", "-"],
        input=payload.encode("utf-8"),
        capture_output=True,
    )
    if res.returncode != 0:
        return f"ERR: {res.stderr.decode().strip()[:140]}"
    return "OK"


def main() -> int:
    parser = argparse.ArgumentParser(description="Inject hub-return.js into all published HTML repos.")
    parser.add_argument("--owner", default=OWNER)
    parser.add_argument("--repo", action="append", help="Limit to specific repo name(s)")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    repos = json.loads(subprocess.check_output(["gh", "api", f"users/{args.owner}/repos?per_page=100&type=owner"]))
    targets = [
        r for r in repos
        if not r.get("fork")
        and r.get("has_pages")
        and r["name"] != f"{args.owner}.github.io"
        and (not args.repo or r["name"] in args.repo)
    ]

    ok, already, errs = 0, 0, 0
    for r in targets:
        name = r["name"]
        branches = [r.get("default_branch") or "main"]
        try:
            p = json.loads(subprocess.check_output(["gh", "api", f"repos/{args.owner}/{name}/pages"], stderr=subprocess.DEVNULL))
            pb = p.get("source", {}).get("branch")
            if pb and pb not in branches:
                branches.append(pb)
        except Exception:
            pass

        for br in branches:
            tree = json.loads(subprocess.check_output(["gh", "api", f"repos/{args.owner}/{name}/git/trees/{br}?recursive=1"]))
            htmls = sorted(
                x["path"]
                for x in tree.get("tree", [])
                if x.get("type") == "blob"
                and x["path"].lower().endswith(".html")
                and not any(x["path"].startswith(pfx) for pfx in IGNORE_PREFIXES)
            )
            for path in htmls:
                st = inject_file(args.owner, name, path, br, dry_run=args.dry_run)
                print(f"[{st:9}] {name}@{br}:{path}")
                if st == "OK":
                    ok += 1
                elif st == "ALREADY":
                    already += 1
                elif st.startswith("ERR"):
                    errs += 1

    print(f"DONE: injected={ok}, already={already}, errors={errs}")
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
