import os
import tempfile
import os, sys, unittest
sys.path.insert(0, os.path.dirname(__file__))
from pathlib import Path

import check_doc_links as links


class DocLinkTests(unittest.TestCase):
    def test_detects_stale_owner_link(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "README.md").write_text("see https://github.com/p3ris0n/bc-forge\n", encoding="utf-8")
            problems = links.find_stale_links(str(root))
            self.assertEqual(len(problems), 1)
            self.assertIn("p3ris0n", problems[0][2])

    def test_canonical_owner_is_allowed(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "README.md").write_text("see https://github.com/BCPathway/bc-forge\n", encoding="utf-8")
            problems = links.find_stale_links(str(root))
            self.assertEqual(problems, [])

    def test_skip_dirs_are_ignored(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            skip = root / "node_modules"
            skip.mkdir()
            (skip / "README.md").write_text("https://github.com/p3ris0n/bc-forge\n", encoding="utf-8")
            problems = links.find_stale_links(str(root))
            self.assertEqual(problems, [])

    def test_main_returns_failure_on_stale_link(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "doc.md").write_text("https://github.com/p3ris0n/bc-forge\n", encoding="utf-8")
            rc = links.main(["check_doc_links.py", str(root)])
            self.assertEqual(rc, 1)


if __name__ == "__main__":
    unittest.main()
