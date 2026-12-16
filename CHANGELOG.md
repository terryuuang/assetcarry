# Changelog

## 0.2.0

- Stage releases directly from GitHub Actions using `terryuuang/assetcarry@v0.2.0`.
- Give deployment steps the staged directory, retained file count, and retained bytes as outputs.
- Exercise the action itself on Linux, macOS, and Windows in CI.

## 0.1.0

- Compare a candidate static build against one or more production builds.
- Stage a fresh deploy directory with retained immutable assets.
- Surface byte and path conflicts, guard added bytes with a retention budget, and emit JSON reports.
- Verify the old-chunk 404 and the staged deployment's HTTP responses with a runnable example.
