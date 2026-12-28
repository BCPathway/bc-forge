#!/usr/bin/env python3
"""Verify every contract event topic has an indexer handler (or is explicitly waived).

Scans contracts/*/src/**/*.rs (non-test) for `env.events().publish((<topic>, ...), ...)`,
then checks that `indexer/src/events.ts` / `indexer/src/indexer.ts` handle the topic
(a `case "<topic>":` arm or a quoted topic literal in events.ts) or that
`scripts/event_parity_allowlist.json` waives it with a reason.

New or modified waiver entries (relative to the PR base ref or the explicit legacy
baseline) must include a GitHub issue URL (`https://github.com/<owner>/<repo>/issues/<n>`)
and a nonempty reason. Existing unchanged legacy waivers remain accepted until migrated.

Exit code 1 when an event is unhandled, when a waiver is stale (event no
longer emitted, or now handled), or when a new/modified waiver is invalid.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Iterable, Mapping, Optional, Union

ROOT = Path(__file__).resolve().parent.parent
ALLOWLIST = ROOT / "scripts" / "event_parity_allowlist.json"
HANDLER_FILES = [ROOT / "indexer/src/events.ts", ROOT / "indexer/src/indexer.ts"]

PUBLISH_RE = re.compile(
    r"publish\(\s*\(\s*(?:symbol_short!\(\s*\"(\w+)\"\s*\)|Symbol::new\(\s*\w+\s*,\s*\"(\w+)\"\s*\))",
    re.S,
)
CASE_RE = re.compile(r"case\s+[\x27\"](\w+)[\x27\"]\s*:")

# Matches a canonical GitHub issue URL (optional fragment) bounded cleanly on the right.
GITHUB_ISSUE_URL_RE = re.compile(
    r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/issues/[1-9]\d*(?:#[^\s)\]]+)?(?=$|[\s.,;:)\]\"'])"
)

_LEGACY_REASON = "Not yet indexed; tracked as backlog (no indexer table for this event)"

# Explicit legacy baseline of pre-existing allowlist entries (grandfathered while unchanged).
LEGACY_WAIVERS: Mapping[str, str] = {
    "admin:prop_cncl": _LEGACY_REASON,
    "admin:prv_cncl": _LEGACY_REASON,
    "admin:prv_exec": _LEGACY_REASON,
    "admin:prv_prop": _LEGACY_REASON,
    "admin:role_chk": _LEGACY_REASON,
    "admin:role_gexp": _LEGACY_REASON,
    "admin:role_grnt": _LEGACY_REASON,
    "admin:role_rvk": _LEGACY_REASON,
    "admin:upg_prop": _LEGACY_REASON,
    "admin:upgraded": _LEGACY_REASON,
    "split:inv_crtd": _LEGACY_REASON,
    "split:mint_dst": _LEGACY_REASON,
    "split:token_rsc": _LEGACY_REASON,
    "split:upgraded": _LEGACY_REASON,
    "token:approve": _LEGACY_REASON,
    "token:clawback": _LEGACY_REASON,
    "token:exec_btch": _LEGACY_REASON,
    "token:fee_cfg": _LEGACY_REASON,
    "token:fee_chg": _LEGACY_REASON,
    "token:fee_exm": _LEGACY_REASON,
    "token:fee_rmv": _LEGACY_REASON,
    "token:fee_tres": _LEGACY_REASON,
    "token:flt_mode": _LEGACY_REASON,
    "token:flt_stat": _LEGACY_REASON,
    "token:init": _LEGACY_REASON,
    "token:locked": _LEGACY_REASON,
    "token:m_allow": _LEGACY_REASON,
    "token:max_sup": _LEGACY_REASON,
    "token:meta_lck": _LEGACY_REASON,
    "token:own_canc": _LEGACY_REASON,
    "token:own_prop": _LEGACY_REASON,
    "token:own_xfer": _LEGACY_REASON,
    "token:paused": _LEGACY_REASON,
    "token:rescue": _LEGACY_REASON,
    "token:scope_pse": _LEGACY_REASON,
    "token:strm_clm": _LEGACY_REASON,
    "token:strm_new": _LEGACY_REASON,
    "token:unpause": _LEGACY_REASON,
    "token:upd_meta": _LEGACY_REASON,
    "token:upd_name": _LEGACY_REASON,
    "token:upd_sym": _LEGACY_REASON,
    "token:upgraded": _LEGACY_REASON,
    "token:withdraw_locked": _LEGACY_REASON,
    "vesting:rescue": _LEGACY_REASON,
    "wrapper:approve": _LEGACY_REASON,
    "wrapper:c_cfg": _LEGACY_REASON,
    "wrapper:dist_rw": _LEGACY_REASON,
    "wrapper:init": _LEGACY_REASON,
    "wrapper:lockup": _LEGACY_REASON,
    "wrapper:paused": _LEGACY_REASON,
    "wrapper:rescue": _LEGACY_REASON,
    "wrapper:unlock": _LEGACY_REASON,
    "wrapper:unpause": _LEGACY_REASON,
    "wrapper:v_state": _LEGACY_REASON,
    "wrapper:w_queued": _LEGACY_REASON,
    "yield_vault:c_cfg": _LEGACY_REASON,
    "yield_vault:init": _LEGACY_REASON,
    "yield_vault:rescue": _LEGACY_REASON,
    "yield_vault:w_queued": _LEGACY_REASON,
}

BaselineSpec = Union[Mapping[str, object], Iterable[str]]


def _read_source_text(path: Path) -> str:
    """Read a source file handling UTF-8 (with optional BOM) and UTF-16 BOM."""
    raw = path.read_bytes()
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16")
    return raw.decode("utf-8-sig")


def emitted_events(root: Path = ROOT) -> set:
    found = set()
    for path in sorted((root / "contracts").glob("*/src/**/*.rs")):
        if path.name in ("test.rs", "proptest.rs") or "tests" in path.parts:
            continue
        contract = path.relative_to(root / "contracts").parts[0]
        text = _read_source_text(path)
        # Drop inline #[cfg(test)] modules.
        text = text.split("#[cfg(test)]")[0]
        for m in PUBLISH_RE.finditer(text):
            found.add((contract, m.group(1) or m.group(2)))
    return found


def handled_topics(files=None) -> set:
    topics = set()
    for f in files or HANDLER_FILES:
        if f.exists():
            topics.update(CASE_RE.findall(f.read_text(encoding="utf-8")))
    return topics


def validate_waiver_value(value: object) -> Optional[str]:
    """Validate a single new/modified waiver entry.

    Returns an error description when invalid, or None when valid.
    Accepts either:
      - a string containing a GitHub issue URL AND a nonempty textual reason, or
      - an object `{"issue": "<github issue url>", "reason": "<nonempty reason>"}`.
    """
    if isinstance(value, str):
        if not value.strip():
            return "waiver reason is empty (must include a GitHub issue URL and nonempty reason)"
        if not GITHUB_ISSUE_URL_RE.search(value):
            return (
                "missing GitHub issue URL "
                "(expected https://github.com/<owner>/<repo>/issues/<number>)"
            )
        reason_without_urls = GITHUB_ISSUE_URL_RE.sub("", value).strip()
        if not re.search(r"[A-Za-z0-9]", reason_without_urls):
            return "missing nonempty reason alongside GitHub issue URL"
        return None

    if isinstance(value, dict):
        issue = value.get("issue")
        reason = value.get("reason")
        if not isinstance(issue, str) or not GITHUB_ISSUE_URL_RE.fullmatch(issue.strip()):
            return (
                "invalid or missing 'issue' GitHub issue URL "
                "(expected https://github.com/<owner>/<repo>/issues/<number>)"
            )
        if not isinstance(reason, str) or not re.search(r"[A-Za-z0-9]", reason.strip()):
            return "missing nonempty 'reason'"
        return None

    return "waiver entry must be a string or an object with 'issue' and 'reason'"


def _is_unchanged_legacy(key: str, value: object, baseline: BaselineSpec) -> bool:
    if isinstance(baseline, Mapping):
        return key in baseline and baseline[key] == value
    return key in baseline


def validate_waivers(
    waived: Mapping[str, object],
    baseline: Optional[BaselineSpec] = None,
) -> list[tuple[str, str]]:
    """Return sorted `(key, error_reason)` tuples for invalid added/modified waivers.

    Existing unchanged waivers present in `baseline` (defaults to `LEGACY_WAIVERS`)
    remain accepted until migrated. Any added or modified entry must provide both
    a GitHub issue URL and a nonempty reason.
    """
    effective_baseline: BaselineSpec = LEGACY_WAIVERS if baseline is None else baseline
    invalid: list[tuple[str, str]] = []
    for key in sorted(waived):
        value = waived[key]
        if _is_unchanged_legacy(key, value, effective_baseline):
            continue
        error = validate_waiver_value(value)
        if error is not None:
            invalid.append((key, error))
    return invalid


def load_allowlist_from_git_ref(
    git_ref: str,
    root: Path = ROOT,
    rel_path: str = "scripts/event_parity_allowlist.json",
) -> Optional[dict]:
    """Load the allowlist JSON at `git_ref`, or return None if unavailable."""
    try:
        proc = subprocess.run(
            ["git", "show", f"{git_ref}:{rel_path}"],
            cwd=str(root),
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return None
    if proc.returncode != 0:
        return None
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return None
    return data if isinstance(data, dict) else None


def resolve_baseline(
    base_ref: Optional[str] = None,
    baseline_file: Optional[Path] = None,
    root: Path = ROOT,
) -> BaselineSpec:
    """Resolve the waiver baseline from CLI args, CI base ref, or LEGACY_WAIVERS."""
    if baseline_file is not None:
        return json.loads(baseline_file.read_text(encoding="utf-8"))

    if base_ref:
        loaded = load_allowlist_from_git_ref(base_ref, root=root)
        if loaded is None:
            raise RuntimeError(
                f"Unable to load scripts/event_parity_allowlist.json from git ref '{base_ref}'"
            )
        return loaded

    env_base_ref = os.environ.get("EVENT_PARITY_BASE_REF") or (
        f"origin/{os.environ['GITHUB_BASE_REF']}"
        if os.environ.get("GITHUB_BASE_REF")
        else None
    )
    if env_base_ref:
        loaded = load_allowlist_from_git_ref(env_base_ref, root=root)
        if loaded is not None:
            return loaded

    return LEGACY_WAIVERS


def check(emitted, handled, waived):
    """Return (handled_rows, missing, stale)."""
    ok = sorted(e for e in emitted if e[1] in handled)
    missing = sorted(e for e in emitted if e[1] not in handled and f"{e[0]}:{e[1]}" not in waived)
    stale = sorted(
        w for w in waived
        if tuple(w.split(":", 1)) not in emitted or w.split(":", 1)[1] in handled
    )
    return ok, missing, stale


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Verify contract event parity against indexer handlers and allowlist waivers."
    )
    parser.add_argument(
        "--allowlist",
        type=Path,
        default=ALLOWLIST,
        help="Path to event_parity_allowlist.json",
    )
    parser.add_argument(
        "--base-ref",
        default=None,
        help="Git ref (e.g. origin/main) to compare added/modified waiver keys against",
    )
    parser.add_argument(
        "--baseline-file",
        type=Path,
        default=None,
        help="Explicit JSON baseline file of legacy waivers",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    emitted = emitted_events()
    handled = handled_topics()
    allowlist_path: Path = args.allowlist
    waived = json.loads(allowlist_path.read_text(encoding="utf-8")) if allowlist_path.exists() else {}
    ok, missing, stale = check(emitted, handled, waived)

    try:
        baseline = resolve_baseline(base_ref=args.base_ref, baseline_file=args.baseline_file)
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    invalid_waivers = validate_waivers(waived, baseline=baseline)

    print(f"{'CONTRACT':<14}{'TOPIC':<18}STATUS")
    for c, t in sorted(emitted):
        status = "handled" if (c, t) in ok else ("waived" if f"{c}:{t}" in waived else "MISSING")
        print(f"{c:<14}{t:<18}{status}")
    print(f"\n{len(ok)} handled, {len(emitted) - len(ok) - len(missing)} waived, {len(missing)} missing")

    if missing:
        print("\nERROR: contract events without an indexer handler:")
        for c, t in missing:
            print(
                f"  - {c}:{t}  (add a case in indexer/src/indexer.ts or waive in "
                "scripts/event_parity_allowlist.json with a GitHub issue URL and reason)"
            )
    if stale:
        print("\nERROR: stale waivers in event_parity_allowlist.json (not emitted, or now handled):")
        for w in stale:
            print(f"  - {w}")
    if invalid_waivers:
        print(
            "\nERROR: invalid waivers in event_parity_allowlist.json "
            "(new/modified waivers must include a GitHub issue URL and nonempty reason):"
        )
        for key, reason in invalid_waivers:
            print(f"  - {key}: {reason}")
    return 1 if missing or stale or invalid_waivers else 0


if __name__ == "__main__":
    sys.exit(main())
