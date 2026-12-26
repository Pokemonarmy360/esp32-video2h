#!/usr/bin/env python3
"""Scan upstream ESP32/Arduino display libraries for newly added controller ICs.

Writes discovered candidates (not yet in displays.json) to candidate_report.md
so a GitHub Actions workflow can open a reviewable issue/PR without silently
polluting displays.json with unverified resolutions or CGRAM offsets.
"""
import json
import os
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = ROOT / "displays.json"
REPORT = ROOT / "candidate_report.md"

HEADERS = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "esp32-video2h-display-watcher",
}
token = os.environ.get("GITHUB_TOKEN")
if token:
    HEADERS["Authorization"] = f"Bearer {token}"

# Upstreams to inspect via the GitHub Contents API
TARGETS = [
    ("Bodmer/TFT_eSPI", "TFT_Drivers"),
    ("lovyan03/LovyanGFX", "src/lgfx/v1/panel"),
    ("moononournation/Arduino_GFX", "src/display"),
]

CONTROLLER_RE = re.compile(
    r"\b((?:ILI|ST|SSD|SH|GC|HX|NT|RM|NV|JD|CO|RA|UC|EPD|LD)\d{3,5}[A-Z]?)\b"
)


def fetch_json(url: str):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    data = json.loads(REGISTRY.read_text(encoding="utf-8"))
    known = set()
    for d in data.get("displays", []):
        for m in CONTROLLER_RE.findall(d.get("controller", "").upper()):
            known.add(m)

    found = {}
    errors = []

    for repo, path in TARGETS:
        url = f"https://api.github.com/repos/{repo}/contents/{path}"
        try:
            items = fetch_json(url)
            if not isinstance(items, list):
                continue
            for item in items:
                name = item.get("name", "")
                for ic in CONTROLLER_RE.findall(name.upper()):
                    if ic not in known:
                        found.setdefault(ic, set()).add(f"{repo}/{path}/{name}")
        except Exception as exc:
            errors.append(f"- `{repo}/{path}`: {exc}")

    lines = [
        "# Upstream Display Controller Scan Report",
        "",
        f"Known controllers in `displays.json`: **{len(known)}**",
        f"New candidate controllers spotted: **{len(found)}**",
        "",
    ]
    if found:
        lines.append("| Controller IC | Seen In |")
        lines.append("| :--- | :--- |")
        for ic in sorted(found):
            refs = ", ".join(f"`{r}`" for r in sorted(found[ic])[:3])
            lines.append(f"| **`{ic}`** | {refs} |")
        lines.append("")
        lines.append("Verify resolution, CGRAM offsets, and bus defaults before adding to `displays.json`.")
    else:
        lines.append("No new controller candidates found outside `displays.json`.")

    if errors:
        lines.append("")
        lines.append("## Fetch Notes")
        lines.extend(errors)

    REPORT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Scanned {len(TARGETS)} upstream trees -> {len(found)} candidate(s).")


if __name__ == "__main__":
    main()
