import contextlib
import io
import pathlib
import tempfile
import unittest

from scripts import check_soroban_ttl_and_panic as lint


class SorobanLintTests(unittest.TestCase):
    def lint_source(self, source: str) -> list[str]:
        with tempfile.TemporaryDirectory(dir=lint.ROOT / "scripts") as directory:
            path = pathlib.Path(directory) / "sample.rs"
            path.write_text(source, encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                return lint.lint_file(path)

    def test_extract_functions_tracks_public_function_body_and_signature(self) -> None:
        functions = lint.extract_functions(
            "pub fn update() -> Result<(), Error> {\n"
            "    storage.set(&key, &value);\n"
            "    Ok(())\n"
            "}\n"
            "fn private_helper() {}\n"
        )

        self.assertEqual(len(functions), 1)
        self.assertEqual(functions[0]["name"], "update")
        self.assertEqual(functions[0]["line"], 1)
        self.assertTrue(functions[0]["writes"])
        self.assertTrue(functions[0]["returns_result"])

    def test_ttl_allow_comment_exempts_state_change(self) -> None:
        failures = self.lint_source(
            "// ttl-allow: delegated helper owns the extension\n"
            "pub fn update() {\n"
            "    storage.set(&key, &value);\n"
            "}\n"
        )

        self.assertEqual(failures, [])

    def test_panic_allow_comment_exempts_result_panic(self) -> None:
        failures = self.lint_source(
            "// panic-allow: invariant violation is fatal\n"
            "pub fn update() -> Result<(), Error> {\n"
            '    panic!("invalid state");\n'
            "}\n"
        )

        self.assertEqual(failures, [])

    def test_cfg_test_module_is_removed_from_production_source(self) -> None:
        source = (
            "pub fn production() {}\n"
            "#[cfg(test)]\n"
            "mod tests {\n"
            "    pub fn test_only() {}\n"
            "}\n"
        )

        production = lint.production_source(source)

        self.assertIn("production", production)
        self.assertNotIn("test_only", production)

    def test_require_auth_guard_needs_panic_allow_comment(self) -> None:
        failures = self.lint_source(
            "pub fn require_admin() {\n"
            "    address.require_auth();\n"
            "}\n"
        )
        self.assertTrue(any("auth-failure panic" in failure for failure in failures))

        allowed_failures = self.lint_source(
            "// panic-allow: authorization failure uses the host panic\n"
            "pub fn require_admin() {\n"
            "    address.require_auth();\n"
            "}\n"
        )
        self.assertEqual(allowed_failures, [])


if __name__ == "__main__":
    unittest.main()
