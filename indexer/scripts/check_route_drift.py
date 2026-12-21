#!/usr/bin/env python3
"""Check that every route in indexer/src/api.ts is documented in openapi.yaml.

Exits non-zero when a route exists in the Express router but is missing from
the OpenAPI spec, or when a path is documented in OpenAPI but has no matching
route in the router. This prevents drift between the implementation and its
documentation.
"""

import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    print("PyYAML is required: pip install pyyaml", file=sys.stderr)
    sys.exit(1)


API_TS = Path("src/api.ts")
OPENAPI_YAML = Path("openapi.yaml")


def extract_api_routes(api_ts: Path) -> set[str]:
    """Extract route paths from router.get/router.post/router.delete calls."""
    text = api_ts.read_text()
    # Match router.<method>("path", ...) patterns
    pattern = re.compile(
        r'router\.(get|post|put|patch|delete)\(\s*"([^"]+)"',
        re.MULTILINE,
    )
    return {match.group(2) for match in pattern.finditer(text)}


def extract_openapi_paths(openapi_yaml: Path) -> set[str]:
    """Extract path keys from the OpenAPI document."""
    doc = yaml.safe_load(openapi_yaml.read_text())
    paths = doc.get("paths", {})
    return set(paths.keys())


def main() -> int:
    api_routes = extract_api_routes(API_TS)
    openapi_paths = extract_openapi_paths(OPENAPI_YAML)

    missing_from_openapi = api_routes - openapi_paths
    undocumented_in_api = openapi_paths - api_routes

    failed = False

    if missing_from_openapi:
        failed = True
        print("Routes in api.ts missing from openapi.yaml:", file=sys.stderr)
        for route in sorted(missing_from_openapi):
            print(f"  - {route}", file=sys.stderr)

    if undocumented_in_api:
        failed = True
        print("Paths in openapi.yaml missing from api.ts:", file=sys.stderr)
        for path in sorted(undocumented_in_api):
            print(f"  - {path}", file=sys.stderr)

    if not failed:
        print(f"OK: {len(api_routes)} routes match {len(openapi_paths)} documented paths.")
        return 0

    print(
        f"\n{len(api_routes)} routes in api.ts vs {len(openapi_paths)} paths in openapi.yaml.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
