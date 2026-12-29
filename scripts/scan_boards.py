#!/usr/bin/env python3
"""Scan upstream Arduino / PlatformIO board registries for new boards.

Writes newly spotted board IDs (not yet represented in boards.json) to
board_candidate_report.md so a GitHub Actions workflow can open a reviewable
issue without polluting boards.json with unverified flash/RAM specs.
"""
import json
import os
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = ROOT / "boards.json"
REPORT = ROOT / "board_candidate_report.md"

HEADERS = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "esp32-video2h-board-watcher",
}
token = os.environ.get("GITHUB_TOKEN")
if token:
    HEADERS["Authorization"] = f"Bearer {token}"

# Upstream board definition trees inspected via GitHub API
TARGETS = [
    ("platformio/platform-espressif32", "boards", r"^(esp32|m5stack|waveshare|seeed|lolin|lilygo|adafruit_.*esp32|arduino_nano_esp32).*\.json$"),
    ("earlephilhower/arduino-pico", "variants", r"^(rpipico|waveshare_rp|seeed_xiao_rp)"),
    ("arduino/ArduinoCore-renesas", "variants", r"^(MINIMA|UNOWIFIR4|NANOR4)"),
]

KNOWN_KEYWORDS = [
    "esp32", "c3", "c5", "c6", "s2", "s3", "p4", "m5stack", "m5stick", "cardputer",
    "atoms3", "waveshare", "xiao", "wemos", "lolin", "d1_mini", "pico", "nano",
    "uno", "mega", "leonardo", "due", "giga", "teensy", "bluepill", "blackpill",
    "lilygo", "t-display", "t_display", "cyd",
]


def fetch_json(url: str):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    data = json.loads(REGISTRY.read_text(encoding="utf-8"))
    known_ids = {b["id"].lower() for b in data.get("boards", [])}
    known_blob = " ".join(
        f'{b["id"]} {b["label"]} {b["mcu"]}'.lower() for b in data.get("boards", [])
    )

    found = {}
    errors = []

    for repo, path, pattern in TARGETS:
        url = f"https://api.github.com/repos/{repo}/contents/{path}"
        regex = re.compile(pattern, re.IGNORECASE)
        try:
            items = fetch_json(url)
            if not isinstance(items, list):
                continue
            for item in items:
                name = item.get("name", "")
                stem = re.sub(r"\.json$", "", name, flags=re.IGNORECASE)
                if not regex.search(name):
                    continue
                norm = stem.lower().replace("-", "_")
                if norm in known_ids or norm in known_blob:
                    continue
                # Highlight boards matching major families that aren't obviously covered yet
                if any(k in norm for k in ("c5", "p4", "rp2350", "waveshare", "atoms3r", "tab5", "cardputer", "nanor4", "xiao")):
                    found.setdefault(stem, set()).add(f"{repo}/{path}/{name}")
        except Exception as exc:
            errors.append(f"- `{repo}/{path}`: {exc}")

    lines = [
        "# Upstream Board Registry Scan Report",
        "",
        f"Known boards in `boards.json`: **{len(known_ids)}**",
        f"New candidate boards spotted: **{len(found)}**",
        "",
    ]
    if found:
        lines.append("| Board ID | Seen In |")
        lines.append("| :--- | :--- |")
        for bid in sorted(found)[:60]:
            refs = ", ".join(f"`{r}`" for r in sorted(found[bid])[:2])
            lines.append(f"| `{bid}` | {refs} |")
        lines.append("")
        lines.append("Verify flash size, SRAM, PSRAM, and partition offsets before adding to `boards.json`.")
    else:
        lines.append("No new board candidates found outside `boards.json`.")

    if errors:
        lines.append("")
        lines.append("## Fetch Notes")
        lines.extend(errors)

    REPORT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Scanned {len(TARGETS)} upstream board trees -> {len(found)} candidate(s).")


if __name__ == "__main__":
    main()
