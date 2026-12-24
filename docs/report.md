# JSON report

With `--json`, AssetCarry writes one report to stdout on exit 0, 1, 3, 4, or 5. Exit 2 emits a diagnostic to stderr. Use the exit status to control the deployment and the report to explain the result.

| Field | Value |
| --- | --- |
| `schemaVersion` | `1` for the format below. |
| `status` | `clean`, `needs-carry`, `blocked`, or `staged`. |
| `assets` | Selected asset directory paths. |
| `preset` | Build preset, when supplied. |
| `previousBuilds` | Number of previous build inputs. |
| `candidateAssetCount` | Number of files in the candidate's selected directories. |
| `unchanged` | Distinct selected paths whose previous content matches the candidate. A path can also appear in conflicts if another previous build disagrees. |
| `carry` | Files to retain, with `path`, `bytes`, and lowercase hexadecimal `sha256`. |
| `carryBytes` | Total bytes represented in `carry`. |
| `conflicts` | Entries with `path` and `reason` (`different-content` or `path-collision`). Path collisions also include the conflicting `against` path. |
| `maxBytes` | Retention budget or `null`. |
| `overBudget` | Whether `carryBytes` exceeds the budget. |
| `output` | Absolute output path, present only after a successful `stage`. |

File paths use forward slashes and are relative to the build root. Report items are sorted by path. If a plan is blocked, the carry list describes the files considered for retention and no output is written.

## Deployed asset verification

The `verify --json` report has `schemaVersion: 1` and `command: "verify"`. It includes `preset` when supplied. It uses exit code `0` for `verified` and `5` for `failed`. Exit code `2` still reports input or local filesystem errors on stderr.

| Field | Value |
| --- | --- |
| `status` | `verified` or `failed`. |
| `baseUrl` | Verified HTTP or HTTPS URL, including any deployment prefix. |
| `checked`, `passed` | Number of unique asset paths tested and number that passed. |
| `failures` | Sorted by build-relative path. Each item has `path` and `reason`. |

Failure reasons include `missing` (HTTP 404 or 410), `html-instead-of-asset` (HTML served for JS or CSS), `wrong-content-type`, `different-content`, `redirect`, `http-status`, `timeout`, and `network-error`. Failures include `httpStatus` and `contentType` where available. For content mismatches, the report supplies the two SHA-256 values, or the expected byte count and minimum received count when the response is already larger than the expected file.

With `--expect-404` or `--check-cache`, the report also includes `probes.checked` and `probes.passed`. These count the extra requests for intentionally missing paths and, for `--check-cache`, the HTML at the base URL. The top-level asset counts keep their existing meaning.

Cache failures use `asset-cache-policy` or `html-cache-policy` and include the observed `cacheControl` value. Asset cache failures also include `minMaxAge`, expressed in seconds. A missing-path probe that receives HTML with HTTP 200 reports `html-instead-of-404`. Other unexpected statuses report `expected-404`.
