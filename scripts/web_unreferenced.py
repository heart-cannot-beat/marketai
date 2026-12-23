"""List the web source files that no page can reach.

The walk starts at every page under ``web/pages`` (API routes included) and at
``web/middleware.ts``, follows their imports, and reports the files under
``web/components``, ``web/hooks`` and ``web/lib`` it never arrives at. No page
or API route uses those files. Some are still used by the operations scripts in
``web/scripts`` (built by ``npm run build:ops``); the report lists those apart,
because they are in use even though no page imports them. The rest are kept
alive, if at all, only by tests.

    python scripts/web_unreferenced.py            # report for people
    python scripts/web_unreferenced.py --json     # the same, for a program

What counts as an import
------------------------
``import ... from``, ``export ... from``, a bare ``import '...'``, ``import()``,
``require()`` and ``require.resolve()`` with a quoted path, and a
``/// <reference path>``. Test files are not walked from, but when the report
names who still imports an unreached file it also reads ``jest.mock()`` and its
relatives, so a spec that only mocks a file is listed with it.

How a path is resolved (the same three ways ``web/tsconfig.json`` allows):

* relative: ``./x``, ``../x``;
* the alias: ``@/lib/x``, ``@/components/x``, ``@/hooks/x``;
* from the web folder itself: ``components/x``, ``hooks/x``, ``lib/x``,
  ``models/x``, ``types/x`` (``baseUrl`` is ``.``).

Anything else is a package and is not followed.

The reading is by pattern, not by a TypeScript parser. An import written inside
a comment or a string still counts, so a file may be reported as reached when
it is not. The other direction, a file in use reported as unreached, needs an
import this script cannot read: ``import()`` or ``require()`` with a computed
path. The ones in reached files are listed at the end of the report so a person
can check them (comment lines are left out). ``make web-verify`` (types, tests
and the build) is the proof that a deletion was safe; this script only says
where to look.

Nothing in the application imports this file. It is a maintenance tool.
"""

from __future__ import annotations

import argparse
import json
import os
import posixpath
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]

#: Files whose imports are read.
SOURCE_SUFFIXES = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
#: What ``./x`` may stand for, in the order TypeScript tries them.
RESOLVE_SUFFIXES = (".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".json")
#: ``./x.js`` may be written for ``./x.ts``.
JS_TO_TS = {".js": (".ts", ".tsx"), ".jsx": (".tsx",), ".mjs": (".mts",), ".cjs": (".cts",)}
#: Folders that hold no source of ours.
SKIPPED_DIRS = {"node_modules", "coverage", "test-results", "playwright-report"}
#: Where the report looks for unreached files.
SCOPE = ("components", "hooks", "lib")
#: Suffixes of the files in scope that are counted.
COUNTED_SUFFIXES = SOURCE_SUFFIXES + (".json",)

_SPEC = r"""(?P<quote>['"`])(?P<spec>[^'"`\n]+)(?P=quote)"""
_COMMENTS = r"(?:/\*.*?\*/\s*)*"
_IMPORTS = re.compile(
    r"(?:"
    r"\bfrom\s*"
    r"|\bimport\s*"
    rf"|\bimport\s*\(\s*{_COMMENTS}"
    rf"|\brequire(?:\.resolve)?\s*\(\s*{_COMMENTS}"
    r"|///\s*<reference\s+path\s*=\s*"
    r")" + _SPEC,
    re.S,
)
_MOCKS = re.compile(
    r"\bjest\.(?:mock|doMock|unmock|dontMock|requireActual|requireMock|createMockFromModule)"
    r"\s*(?:<[^>()]*>)?\s*\(\s*" + _SPEC,
    re.S,
)
_CALLS = re.compile(r"\b(?:import|require(?:\.resolve)?)\s*\(")
_LITERAL_ARGUMENT = re.compile(rf"\s*{_COMMENTS}{_SPEC}", re.S)


@dataclass
class Unreached:
    path: str
    lines: int
    #: True when a script in ``web/scripts`` reaches the file.
    used_by_script: bool = False
    imported_by: list[tuple[str, str]] = field(default_factory=list)


@dataclass
class Survey:
    roots: list[str]
    in_scope: int
    reached_in_scope: int
    unreached: list[Unreached]
    #: ``(file, line, text)`` for computed imports in reached files.
    not_followed: list[tuple[str, int, str]]

    @property
    def unused(self) -> list[Unreached]:
        """Unreached files no operations script uses either."""
        return [item for item in self.unreached if not item.used_by_script]

    @property
    def script_only(self) -> list[Unreached]:
        return [item for item in self.unreached if item.used_by_script]


def list_files(web: Path) -> set[str]:
    """Every file under ``web``, as a path relative to it with ``/`` separators."""
    found: set[str] = set()
    for folder, dirs, names in os.walk(web):
        dirs[:] = [d for d in dirs if d not in SKIPPED_DIRS and not d.startswith(".")]
        for name in names:
            found.add(Path(folder, name).relative_to(web).as_posix())
    return found


def read_imports(text: str, *, with_mocks: bool = False) -> tuple[set[str], list[tuple[int, str]]]:
    """The quoted paths a file imports, and the computed ones it could not read.

    The second value is ``(line number, the line)`` for each ``import()`` or
    ``require()`` whose argument is not a plain quoted path.
    """
    specs: set[str] = set()
    patterns = (_IMPORTS, _MOCKS) if with_mocks else (_IMPORTS,)
    for pattern in patterns:
        for match in pattern.finditer(text):
            if "${" not in match["spec"]:
                specs.add(match["spec"])

    computed: list[tuple[int, str]] = []
    for call in _CALLS.finditer(text):
        argument = _LITERAL_ARGUMENT.match(text, call.end())
        if argument and "${" not in argument["spec"]:
            continue
        line = text.count("\n", 0, call.start()) + 1
        start = text.rfind("\n", 0, call.start()) + 1
        before = text[start : call.start()].lstrip()
        if before.startswith(("*", "/*")) or "//" in before:
            continue
        computed.append((line, text.splitlines()[line - 1].strip()))
    return specs, computed


def resolve(files: set[str], top_level: set[str], importer: str, spec: str) -> str | None:
    """The file ``spec`` names when imported from ``importer``, or ``None``.

    ``None`` means a package, a path outside the web folder, or a path that
    names nothing.
    """
    if spec.startswith("."):
        base = posixpath.normpath(posixpath.join(posixpath.dirname(importer), spec))
        if base.startswith(".."):
            return None
    elif spec.startswith("@/"):
        base = posixpath.normpath(spec[2:])
    elif spec.split("/", 1)[0] in top_level:
        base = posixpath.normpath(spec)
    else:
        return None

    if base in files:
        return base
    for suffix in RESOLVE_SUFFIXES:
        if base + suffix in files:
            return base + suffix
    stem, extension = posixpath.splitext(base)
    for suffix in JS_TO_TS.get(extension, ()):
        if stem + suffix in files:
            return stem + suffix
    for suffix in RESOLVE_SUFFIXES:
        if f"{base}/index{suffix}" in files:
            return f"{base}/index{suffix}"
    return None


def is_test(path: str) -> bool:
    parts = path.split("/")
    return (
        parts[0] in ("__tests__", "tests", "e2e")
        or "__tests__" in parts
        or ".spec." in parts[-1]
        or ".test." in parts[-1]
    )


def kind_of(path: str, unreached: set[str]) -> str:
    """What sort of file still imports an unreached one."""
    if path.split("/")[0] == "e2e":
        return "e2e"
    if is_test(path):
        return "test"
    if path in unreached:
        return "unreached"
    if path.split("/")[0] == "scripts":
        return "script"
    return "other"


def survey(web: Path, scope: tuple[str, ...] = SCOPE) -> Survey:
    files = list_files(web)
    top_level = {path.split("/", 1)[0] for path in files if "/" in path}
    sources = sorted(path for path in files if path.endswith(SOURCE_SUFFIXES))

    edges: dict[str, set[str]] = {}
    computed: dict[str, list[tuple[int, str]]] = {}
    for path in sources:
        text = (web / path).read_text(encoding="utf-8", errors="replace")
        specs, computed[path] = read_imports(text, with_mocks=is_test(path))
        targets = {resolve(files, top_level, path, spec) for spec in specs}
        edges[path] = {target for target in targets if target and target != path}

    roots = [path for path in sources if path.startswith("pages/")]
    roots += [path for path in sources if path in ("middleware.ts", "middleware.js")]

    reached = walk(edges, roots)
    by_scripts = walk(edges, [path for path in sources if path.startswith("scripts/")])

    in_scope = sorted(
        path
        for path in files
        if path.split("/", 1)[0] in scope and path.endswith(COUNTED_SUFFIXES)
    )
    missing = [path for path in in_scope if path not in reached]
    missing_set = set(missing)

    importers: dict[str, list[str]] = {path: [] for path in missing}
    for importer, targets in edges.items():
        for target in targets & missing_set:
            importers[target].append(importer)

    unreached = [
        Unreached(
            path=path,
            lines=count_lines(web / path),
            used_by_script=path in by_scripts,
            imported_by=[(who, kind_of(who, missing_set)) for who in sorted(importers[path])],
        )
        for path in missing
    ]
    not_followed = [
        (path, line, text) for path in sorted(reached) for line, text in computed.get(path, ())
    ]
    return Survey(
        roots=roots,
        in_scope=len(in_scope),
        reached_in_scope=len(in_scope) - len(missing),
        unreached=unreached,
        not_followed=not_followed,
    )


def walk(edges: dict[str, set[str]], start: list[str]) -> set[str]:
    """Every file the imports lead to from ``start``, ``start`` included."""
    seen: set[str] = set()
    queue = list(start)
    while queue:
        path = queue.pop()
        if path in seen:
            continue
        seen.add(path)
        queue.extend(edges.get(path, ()))
    return seen


def count_lines(path: Path) -> int:
    text = path.read_text(encoding="utf-8", errors="replace")
    return text.count("\n") + (1 if text and not text.endswith("\n") else 0)


def as_text(result: Survey, prefix: str = "web/") -> str:
    pages = sum(1 for root in result.roots if root.startswith("pages/"))
    others = ", ".join(prefix + root for root in result.roots if not root.startswith("pages/"))
    out = [
        f"Start: {pages} files under {prefix}pages, plus {others or 'no middleware'}",
        f"Files under {', '.join(prefix + s for s in SCOPE)}: {result.in_scope}",
        f"Reached: {result.reached_in_scope}",
        f"Not reached: {_total(result.unreached)}",
        f"  used by a script in {prefix}scripts: {_total(result.script_only)}",
        f"  used by tests only, or by nothing: {_total(result.unused)}",
    ]
    for title, items in (
        ("Used by tests only, or by nothing", result.unused),
        (f"Not reached from a page, but used by a script in {prefix}scripts", result.script_only),
    ):
        if not items:
            continue
        out += ["", f"{title}:"]
        for item in items:
            out.append(f"{prefix}{item.path}  ({item.lines} lines)")
            for who, kind in item.imported_by:
                out.append(f"    imported by {prefix}{who}  [{kind}]")
    if result.not_followed:
        out += ["", f"Computed imports in reached files, not followed ({len(result.not_followed)}):"]
        out += [f"    {prefix}{path}:{line}  {text}" for path, line, text in result.not_followed]
    return "\n".join(out) + "\n"


def _total(items: list[Unreached]) -> str:
    return f"{len(items)} files, {sum(item.lines for item in items):,} lines"


def as_json(result: Survey) -> str:
    return json.dumps(
        {
            "roots": result.roots,
            "in_scope": result.in_scope,
            "reached_in_scope": result.reached_in_scope,
            "unreached": [
                {
                    "path": item.path,
                    "lines": item.lines,
                    "used_by_script": item.used_by_script,
                    "imported_by": [{"path": who, "kind": kind} for who, kind in item.imported_by],
                }
                for item in result.unreached
            ],
            "not_followed": [
                {"path": path, "line": line, "text": text} for path, line, text in result.not_followed
            ],
        },
        indent=2,
    ) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--web-dir", type=Path, default=REPO / "web", help="the web folder (default: web/)")
    parser.add_argument("--json", action="store_true", help="print JSON instead of the report")
    args = parser.parse_args(argv)
    if not (args.web_dir / "pages").is_dir():
        parser.error(f"{args.web_dir} has no pages folder")
    result = survey(args.web_dir)
    sys.stdout.write(as_json(result) if args.json else as_text(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
