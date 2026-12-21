import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "check_wasm_size.py"


class WasmSizeCheckTests(unittest.TestCase):
    def run_script(self, wasm_dir: Path, budget: Path):
        return subprocess.run(
            [sys.executable, str(SCRIPT), "--wasm-dir", str(wasm_dir), "--budget", str(budget)],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_within_budget_passes(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            wasm = root / "wasm"
            wasm.mkdir()
            (wasm / "a.wasm").write_bytes(b"x" * 100)
            budget = root / "budget.json"
            budget.write_text(json.dumps({"budgets": {"a.wasm": 200}}))
            res = self.run_script(wasm, budget)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_over_budget_fails(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            wasm = root / "wasm"
            wasm.mkdir()
            (wasm / "a.wasm").write_bytes(b"x" * 300)
            budget = root / "budget.json"
            budget.write_text(json.dumps({"budgets": {"a.wasm": 200}}))
            res = self.run_script(wasm, budget)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("exceed their budget", res.stdout)

    def test_unbudgeted_artifact_fails(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            wasm = root / "wasm"
            wasm.mkdir()
            (wasm / "a.wasm").write_bytes(b"x" * 100)
            budget = root / "budget.json"
            budget.write_text(json.dumps({"budgets": {}}))
            res = self.run_script(wasm, budget)
            self.assertNotEqual(res.returncode, 0)

    def test_missing_directory_fails(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            budget = root / "budget.json"
            budget.write_text(json.dumps({"budgets": {"a.wasm": 1}}))
            res = self.run_script(root / "missing", budget)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("WASM output directory not found", res.stdout)

    def test_stale_budget_warns_but_passes_when_artifacts_ok(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            wasm = root / "wasm"
            wasm.mkdir()
            (wasm / "a.wasm").write_bytes(b"x" * 100)
            budget = root / "budget.json"
            budget.write_text(json.dumps({"budgets": {"a.wasm": 200, "old.wasm": 100}}))
            res = self.run_script(wasm, budget)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("stale", res.stdout.lower())


if __name__ == "__main__":
    unittest.main()
