# JSON report

With `--json`, AssetCarry writes one report to stdout on exit 0, 1, 3, or 4. Exit 2 emits a diagnostic to stderr. Use the exit status to control the deployment and the report to explain the result.

| Field | Value |
| --- | --- |
| `schemaVersion` | `1` for the format below. |
| `status` | `clean`, `needs-carry`, `blocked`, or `staged`. |
| `assets` | Selected asset directory paths. |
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
