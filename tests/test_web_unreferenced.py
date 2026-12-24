"""scripts/web_unreferenced.py: which web files no page can reach.

The cleanup of the old flow deletes what this script lists, so the tests pin
the two ways it could mislead: missing a way a page imports a file (a file in
use would be listed), and following something that is not ours.
"""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from scripts import web_unreferenced

TREE = {
    # Roots: pages, API routes, the middleware.
    "pages/index.tsx": """
        import React from 'react';
        import Card from '@/components/Card';
        import { format } from '../lib/format';
        import {
          many,
          names,
        } from "lib/multiline";
        import 'lib/side-effect';
        export { again } from 'hooks/reexported';
        const Lazy = dynamic(() => import('components/Lazy'));
        const Named = dynamic(() => import(/* webpackChunkName: "n" */ '@/components/Named'));
        const legacy = require('lib/required');
        const shape: import('types').Shape = null;
        const plugin = await import(`@/lib/plugins/${name}`);
    """,
    "pages/api/items.ts": """
        import { Item } from 'models/item';
    """,
    "middleware.ts": """
        import { guard } from '@/lib/guard';
    """,
    "models/item.ts": "import { db } from '@/lib/db';",
    "types/index.ts": "export type Shape = null;",
    # Reached.
    "components/Card.tsx": "import { parts } from './card';",
    "components/card/index.ts": "export * from './parts';",
    "components/card/parts.ts": "export const parts = 1;",
    "components/Lazy.tsx": "import data from '../lib/data.json';",
    "components/Named.tsx": "export default null;",
    "hooks/reexported.ts": "import type { Generated } from '@/lib/generated';",
    "lib/format.ts": "export const format = 1;",
    "lib/multiline.ts": "export const many = 1, names = 2;",
    "lib/side-effect.ts": "",
    "lib/required.js": "module.exports = require('./written-as-js.js');",
    "lib/written-as-js.ts": "export {};",
    "lib/generated.d.ts": "export type Generated = null;",
    "lib/data.json": "{}",
    "lib/guard.ts": "export const guard = 1;",
    "lib/db.ts": "export const db = 1;",
    "lib/plugins/one.ts": "export {};",
    # Not reached: only each other, a test, an e2e helper or a script uses them.
    "components/Old.tsx": """
        import { format } from '@/lib/format';
        import { oldOnly } from '@/lib/old-only';
    """,
    "lib/old-only.ts": "export const oldOnly = 1;\nexport const second = 2;\n",
    "lib/mocked-only.ts": "export {};",
    "lib/e2e-only.ts": "export {};",
    "lib/ops/index.ts": "export * from './task';",
    "lib/ops/task.ts": "export {};",
    "hooks/unused.ts": "export {};",
    "__tests__/old.spec.tsx": """
        import Old from '@/components/Old';
        jest.mock('@/lib/mocked-only');
    """,
    "e2e/helper.ts": "import '../lib/e2e-only';",
    "scripts/run-task.ts": "import { task } from '../lib/ops';",
    # Not ours, or not an import of ours.
    "node_modules/react/index.js": "require('../../lib/plugins/one');",
    "lib/react.ts": "export {};",
    "pages/notes.md": "import x from '@/hooks/unused'",
}

UNREACHED = [
    "components/Old.tsx",
    "hooks/unused.ts",
    "lib/e2e-only.ts",
    "lib/mocked-only.ts",
    "lib/old-only.ts",
    "lib/ops/index.ts",
    "lib/ops/task.ts",
    "lib/plugins/one.ts",
    "lib/react.ts",
]


class WebUnreferencedTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.web = Path(folder.name) / "web"
        for name, text in TREE.items():
            path = self.web / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        self.result = web_unreferenced.survey(self.web)
        self.by_path = {item.path: item for item in self.result.unreached}

    def test_every_page_api_route_and_the_middleware_is_a_start(self) -> None:
        self.assertEqual(
            sorted(self.result.roots), ["middleware.ts", "pages/api/items.ts", "pages/index.tsx"]
        )

    def test_only_files_no_page_reaches_are_listed(self) -> None:
        # Everything else in the tree is reached through one of: a relative
        # path, the @/ alias, a path from the web folder, a folder's index, a
        # re-export, import(), require(), a type import, a .js name for a .ts
        # file, a .d.ts, a JSON file, or a model in between.
        self.assertEqual(sorted(self.by_path), UNREACHED)
        self.assertEqual(self.result.in_scope, 24)
        self.assertEqual(self.result.reached_in_scope, 24 - len(UNREACHED))

    def test_a_package_is_not_mistaken_for_a_file_of_the_same_name(self) -> None:
        # `import React from 'react'` is the package, not web/lib/react.ts.
        self.assertIn("lib/react.ts", self.by_path)

    def test_the_report_says_who_still_imports_an_unreached_file(self) -> None:
        self.assertEqual(
            self.by_path["components/Old.tsx"].imported_by, [("__tests__/old.spec.tsx", "test")]
        )
        self.assertEqual(
            self.by_path["lib/old-only.ts"].imported_by, [("components/Old.tsx", "unreached")]
        )
        self.assertEqual(self.by_path["lib/e2e-only.ts"].imported_by, [("e2e/helper.ts", "e2e")])
        self.assertEqual(self.by_path["hooks/unused.ts"].imported_by, [])
        self.assertEqual(self.by_path["lib/old-only.ts"].lines, 2)

    def test_a_spec_that_only_mocks_a_file_is_listed_with_it(self) -> None:
        self.assertEqual(
            self.by_path["lib/mocked-only.ts"].imported_by, [("__tests__/old.spec.tsx", "test")]
        )

    def test_files_an_operations_script_uses_are_listed_apart(self) -> None:
        self.assertEqual(
            [item.path for item in self.result.script_only], ["lib/ops/index.ts", "lib/ops/task.ts"]
        )
        self.assertEqual(
            self.by_path["lib/ops/index.ts"].imported_by, [("scripts/run-task.ts", "script")]
        )
        self.assertNotIn("lib/ops/task.ts", [item.path for item in self.result.unused])

    def test_a_computed_import_in_a_reached_file_is_reported_not_followed(self) -> None:
        self.assertIn("lib/plugins/one.ts", self.by_path)
        self.assertEqual(
            self.result.not_followed,
            [("pages/index.tsx", 15, "const plugin = await import(`@/lib/plugins/${name}`);")],
        )

    def test_a_comment_that_mentions_an_import_is_not_reported(self) -> None:
        _, computed = web_unreferenced.read_imports(
            "/**\n * goes with its import (#54).\n */\n// require(name) is gone\nrequire(name);\n"
        )
        self.assertEqual(computed, [(5, "require(name);")])

    def test_the_text_report_and_the_json_report_agree(self) -> None:
        text = web_unreferenced.as_text(self.result)
        self.assertIn("Start: 2 files under web/pages, plus web/middleware.ts", text)
        self.assertIn("Not reached: 9 files, 13 lines", text)
        self.assertIn("  used by a script in web/scripts: 2 files, 2 lines", text)
        self.assertIn("  used by tests only, or by nothing: 7 files, 11 lines", text)
        self.assertIn(
            "web/components/Old.tsx  (4 lines)\n    imported by web/__tests__/old.spec.tsx  [test]",
            text,
        )

        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(web_unreferenced.main(["--web-dir", str(self.web), "--json"]), 0)
        report = json.loads(out.getvalue())
        self.assertEqual([item["path"] for item in report["unreached"]], UNREACHED)
        self.assertEqual(
            [item["path"] for item in report["unreached"] if item["used_by_script"]],
            ["lib/ops/index.ts", "lib/ops/task.ts"],
        )
        self.assertEqual(report["not_followed"][0]["line"], 15)

    def test_the_repository_itself_can_be_surveyed(self) -> None:
        result = web_unreferenced.survey(web_unreferenced.REPO / "web")
        self.assertIn("middleware.ts", result.roots)
        self.assertGreater(result.reached_in_scope, 0)


if __name__ == "__main__":
    unittest.main()
