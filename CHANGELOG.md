# Changelog

## 0.5.1

- Reject repeated single-value CLI options with a usage error.
- Interpret repeated flag-style Cache-Control directives consistently across HTTP header lines.
- Report a missing parent directory for `--out` as a usage error.
- Expand regression coverage for HTTP status and connection failures, timeout validation, response byte bounds, asset/HTML caching policy, and seeded staging invariants.
- Clarify that verify failures (exit code 5) still emit a JSON report.

## 0.5.0

- Add the Angular application-build preset for root-level hashed JavaScript and CSS and fingerprinted media.
- Check, stage, and verify Angular browser builds, including root-level missing-asset probes and content conflicts at reused asset URLs.
- Support the preset in the GitHub Action.

## 0.4.0

- Probe missing asset paths with `verify --expect-404` to catch an SPA rewrite that sends HTML with HTTP 200 for nonexistent chunks.
- Check immutable asset and revalidated HTML caching with `verify --check-cache`. Use `--min-max-age` to enforce a minimum asset cache lifetime.
- Report asset verification and explicit HTTP probe counts separately.

## 0.3.0

- Verify old and new build assets against a deployed preview or production URL.
- Detect old chunks masked by a successful HTML response, wrong JavaScript or CSS MIME types, missing files, and wrong bytes.
- Add a browser-error troubleshooting guide and a runnable demonstration of an SPA fallback hiding a broken chunk.

## 0.2.0

- Stage releases directly from GitHub Actions using `terryuuang/assetcarry@v0.2.0`.
- Give deployment steps the staged directory, retained file count, and retained bytes as outputs.
- Exercise the action itself on Linux, macOS, and Windows in CI.

## 0.1.0

- Compare a candidate static build against one or more production builds.
- Stage a fresh deploy directory with retained immutable assets.
- Surface byte and path conflicts, guard added bytes with a retention budget, and emit JSON reports.
- Verify the old-chunk 404 and the staged deployment's HTTP responses with a runnable example.
