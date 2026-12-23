#!/usr/bin/env python3
"""Tests for check_event_parity.py. Run: python3 -m unittest scripts/test_check_event_parity.py"""
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_event_parity as cep  # noqa: E402


class EventParity(unittest.TestCase):
    def _waived(self):
        return json.loads(cep.ALLOWLIST.read_text(encoding="utf-8"))

    def test_codebase_is_clean(self):
        waived = self._waived()
        ok, missing, stale = cep.check(cep.emitted_events(), cep.handled_topics(), waived)
        invalid = cep.validate_waivers(waived)
        self.assertEqual(missing, [])
        self.assertEqual(stale, [])
        self.assertEqual(invalid, [])
        self.assertTrue(ok)

    def test_mock_omission_is_caught(self):
        emitted = cep.emitted_events() | {("token", "brand_new")}
        _, missing, _ = cep.check(emitted, cep.handled_topics(), self._waived())
        self.assertEqual(missing, [("token", "brand_new")])

    def test_removed_handler_is_caught(self):
        handled = cep.handled_topics() - {"mint"}
        _, missing, _ = cep.check(cep.emitted_events(), handled, self._waived())
        self.assertIn(("token", "mint"), missing)

    def test_stale_waiver_is_caught(self):
        waived = dict(self._waived(), **{"token:mint": "x", "token:gone": "x"})
        _, _, stale = cep.check(cep.emitted_events(), cep.handled_topics(), waived)
        self.assertEqual(sorted(stale), ["token:gone", "token:mint"])

    def test_new_waiver_without_issue_link_is_rejected(self):
        waived = dict(
            self._waived(),
            **{"token:brand_new": "Not yet indexed; tracked as backlog"},
        )
        invalid = cep.validate_waivers(waived)
        self.assertEqual(len(invalid), 1)
        key, reason = invalid[0]
        self.assertEqual(key, "token:brand_new")
        self.assertIn("GitHub issue URL", reason)

    def test_new_waiver_with_issue_link_only_and_empty_reason_is_rejected(self):
        waived = dict(
            self._waived(),
            **{
                "token:url_only": "https://github.com/BCPathway/bc-forge/issues/1649",
                "token:url_and_punct": "https://github.com/BCPathway/bc-forge/issues/1649 - : ()",
            },
        )
        invalid = dict(cep.validate_waivers(waived))
        self.assertEqual(sorted(invalid), ["token:url_and_punct", "token:url_only"])
        self.assertIn("nonempty reason", invalid["token:url_only"])
        self.assertIn("nonempty reason", invalid["token:url_and_punct"])

    def test_new_waiver_with_non_github_or_non_issue_url_is_rejected(self):
        waived = dict(
            self._waived(),
            **{
                "token:short_ref": "Tracked in #1649 waiting for schema",
                "token:repo_url": "Pending table https://github.com/BCPathway/bc-forge",
                "token:other_host": "Pending table https://example.com/BCPathway/bc-forge/issues/1649",
                "token:bad_number": "Pending table https://github.com/BCPathway/bc-forge/issues/1649abc",
            },
        )
        invalid = dict(cep.validate_waivers(waived))
        self.assertEqual(
            sorted(invalid),
            ["token:bad_number", "token:other_host", "token:repo_url", "token:short_ref"],
        )

    def test_new_waiver_with_valid_issue_link_and_reason_passes(self):
        waived = dict(
            self._waived(),
            **{
                "token:brand_new": (
                    "Waiting on dedicated indexer table "
                    "(https://github.com/BCPathway/bc-forge/issues/1649)"
                ),
                "token:structured_new": {
                    "issue": "https://github.com/BCPathway/bc-forge/issues/1649",
                    "reason": "Waiting on indexer schema migration",
                },
            },
        )
        invalid = cep.validate_waivers(waived)
        self.assertEqual(invalid, [])

    def test_existing_unchanged_waivers_remain_accepted(self):
        waived = self._waived()
        self.assertEqual(cep.validate_waivers(waived), [])
        # Also verify explicit PR-base comparison preserves unchanged entries
        custom_base = {"token:legacy_evt": "Legacy reason without link"}
        self.assertEqual(
            cep.validate_waivers({"token:legacy_evt": "Legacy reason without link"}, baseline=custom_base),
            [],
        )

    def test_modified_legacy_waiver_requires_issue_link(self):
        waived = self._waived()
        waived["token:approve"] = "Edited backlog note without an issue link"
        invalid = dict(cep.validate_waivers(waived))
        self.assertIn("token:approve", invalid)

        waived["token:approve"] = (
            "Pending approval indexing (https://github.com/BCPathway/bc-forge/issues/1649)"
        )
        self.assertEqual(cep.validate_waivers(waived), [])

    def test_main_reports_invalid_waiver_keys_and_exits_nonzero(self):
        waived = dict(
            self._waived(),
            **{"token:brand_new": "No link provided"},
        )
        emitted = cep.emitted_events() | {("token", "brand_new")}
        with tempfile.TemporaryDirectory() as tmpdir:
            allowlist_path = Path(tmpdir) / "event_parity_allowlist.json"
            allowlist_path.write_text(json.dumps(waived), encoding="utf-8")
            stdout = io.StringIO()
            with mock.patch.object(cep, "emitted_events", return_value=emitted):
                with redirect_stdout(stdout):
                    exit_code = cep.main(["--allowlist", str(allowlist_path)])
            output = stdout.getvalue()
            self.assertEqual(exit_code, 1)
            self.assertIn("token:brand_new", output)
            self.assertIn("GitHub issue URL", output)


if __name__ == "__main__":
    unittest.main()
