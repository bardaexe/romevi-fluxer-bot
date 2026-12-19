#!/usr/bin/env python3
# Copyright (c) 2026 ROME VI and the ROME VI contributors.
# SPDX-License-Identifier: LicenseRef-ROMEVI-1.0
"""Checks that every tracked source file names the license the root LICENSE gives its path.

    python scripts/check-licenses.py           check; exits 1 when a file is wrong
    python scripts/check-licenses.py --fix     add the missing SPDX lines (a line that is there
                                               is never changed: fix a wrong one by hand)
    python scripts/check-licenses.py --list    print each checked file with its license

The map is scripts/license-map.toml: the first `[[paths]]` rule whose pattern matches a file
gives its license, otherwise `default`. A file passes when:

- its first lines hold `SPDX-License-Identifier: <the license of its path>` (files whose
  extension is in `headers`; others are covered by the root LICENSE alone);
- it is outside the GPL paths and does not say that code in it was ported, taken or copied
  from a GPL project (`gpl_sources`): such code may live only in the GPL paths.
"""

from __future__ import annotations

import re
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAP = Path(__file__).resolve().parent / "license-map.toml"
GPL = "GPL-3.0-or-later"
HEAD_LINES = 12

# Comment syntax per extension: (line prefix, line suffix).
COMMENTS = {
    "rs": ("//", ""), "ts": ("//", ""), "tsx": ("//", ""), "js": ("//", ""), "jsx": ("//", ""),
    "mjs": ("//", ""), "cjs": ("//", ""), "h": ("//", ""), "c": ("//", ""), "cpp": ("//", ""),
    "hpp": ("//", ""), "hlsl": ("//", ""), "hlsli": ("//", ""), "wgsl": ("//", ""),
    "css": ("/*", " */"), "scss": ("//", ""), "html": ("<!--", " -->"),
    "lua": ("--", ""), "sql": ("--", ""), "py": ("#", ""), "ps1": ("#", ""), "psm1": ("#", ""),
    "sh": ("#", ""), "toml": ("#", ""), "yml": ("#", ""), "yaml": ("#", ""),
}

SPDX = re.compile(r"SPDX-License-Identifier:\s*([^\s*>-][^\r\n]*?)\s*(?:\*/|-->)?\s*$", re.M)
PORTED = re.compile(
    r"\b(?:ported|taken|copied|adapted|derived)\s+(?:\w+\s+){0,3}from\b.{0,160}?\b(NAMES)\b",
    re.I | re.S,
)


def glob_regex(pattern: str) -> re.Pattern[str]:
    """A path pattern: `**` any number of folders, `*` within one name, `?` one character."""
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif pattern.startswith("**", i):
            out, i = out + ".*", i + 2
        elif pattern[i] == "*":
            out, i = out + "[^/]*", i + 1
        elif pattern[i] == "?":
            out, i = out + "[^/]", i + 1
        else:
            out, i = out + re.escape(pattern[i]), i + 1
    if pattern.endswith("/"):
        out += ".*"
    return re.compile(out + r"\Z")


class Map:
    def __init__(self, path: Path) -> None:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        self.default: str = data["default"]
        self.copyright: str = data.get("copyright", "")
        self.headers: set[str] = set(data.get("headers", []))
        self.skip = [glob_regex(p) for p in data.get("skip", [])]
        self.rules = [
            (rule["license"], [glob_regex(p) for p in rule["match"]], rule.get("copyright"))
            for rule in data.get("paths", [])
        ]
        names = data.get("gpl_sources", [])
        self.ported = (
            re.compile(
                PORTED.pattern.replace("NAMES", "|".join(map(re.escape, names))), PORTED.flags
            )
            if names
            else None
        )

    def rule(self, path: str) -> tuple[str, str]:
        for license, patterns, copyright in self.rules:
            if any(p.match(path) for p in patterns):
                return license, copyright if copyright is not None else self.copyright
        return self.default, self.copyright

    def skipped(self, path: str) -> bool:
        return any(p.match(path) for p in self.skip)


def tracked() -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "-z"], cwd=ROOT, check=True, capture_output=True
    ).stdout
    return sorted(p for p in out.decode("utf-8").split("\0") if p)


def extension(path: str) -> str:
    name = path.rsplit("/", 1)[-1]
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def header_insert(text: str, ext: str, lines: list[str]) -> str:
    """`text` with `lines` (already commented) at its top, after a shebang, an encoding line or a
    doctype, in the file's own line endings."""
    newline = "\r\n" if "\r\n" in text else "\n"
    bom = "﻿" if text.startswith("﻿") else ""
    body = text[len(bom):]
    keep = ""
    first = body.split("\n", 1)[0]
    if (first.startswith("#!") and not first.startswith("#![")) or (ext == "html" and first.lower().startswith("<!doctype")):
        keep, body = first + "\n", body.split("\n", 1)[1] if "\n" in body else ""
        if ext == "py":
            second = body.split("\n", 1)[0]
            if re.match(r"#.*coding[:=]", second):
                keep, body = keep + second + "\n", body.split("\n", 1)[1]
    elif ext == "py" and re.match(r"#.*coding[:=]", first):
        keep, body = first + "\n", body.split("\n", 1)[1] if "\n" in body else ""
    block = newline.join(lines) + newline
    # A blank line after the header unless the file opens with its own comment block.
    if body and not body.startswith(("\r\n", "\n")):
        block += newline
    return bom + keep + block + body


def main(argv: list[str]) -> int:
    fix, show = "--fix" in argv, "--list" in argv
    licenses = Map(MAP)
    problems: list[str] = []
    fixed = 0
    for path in tracked():
        file = ROOT / path
        if not file.is_file() or licenses.skipped(path):
            continue
        ext = extension(path)
        license, copyright = licenses.rule(path)
        if ext not in licenses.headers:
            continue
        try:
            text = file.read_bytes().decode("utf-8")
        except UnicodeDecodeError:
            continue
        if show:
            print(f"{license:24} {path}")
        head = "\n".join(text.splitlines()[:HEAD_LINES])
        found = SPDX.search(head)
        if found is None:
            if fix:
                prefix, suffix = COMMENTS[ext]
                lines = [f"{prefix} {copyright}{suffix}"] if copyright else []
                lines.append(f"{prefix} SPDX-License-Identifier: {license}{suffix}")
                text = header_insert(text, ext, lines)
                file.write_bytes(text.encode("utf-8"))
                fixed += 1
            else:
                problems.append(f"{path}: no SPDX-License-Identifier line (expected {license})")
        elif found.group(1).strip() != license:
            problems.append(
                f"{path}: SPDX-License-Identifier is {found.group(1).strip()}, "
                f"the map says {license}"
            )
        if licenses.ported and license != GPL:
            hit = licenses.ported.search(text)
            if hit:
                problems.append(
                    f"{path}: says it holds code from {hit.group(1)} (GPL) but is outside the "
                    "GPL paths of the root LICENSE"
                )
    for problem in problems:
        print(problem, file=sys.stderr)
    if fix:
        print(f"added {fixed} SPDX header(s)")
    if problems:
        print(f"{len(problems)} problem(s); the map is scripts/license-map.toml", file=sys.stderr)
        return 1
    if not fix:
        print("every file names the license of its path")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
