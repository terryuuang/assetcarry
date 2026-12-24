# AssetCarry

**Prevent missing-file errors in browser tabs left open during a static website deploy.**

[Traditional Chinese documentation](docs/README.zh-TW.md)

A customer leaves your dashboard open. You deploy an update. They click **Reports** for the first time, and the tab requests yesterday’s `reports-old.js`. The new deployment only has `reports-new.js`, so the old URL returns 404 and Reports fails to open.

Browsers often report this as `Failed to fetch dynamically imported module` or `ChunkLoadError`. If your single-page app host serves `index.html` for missing files, the request can even return `200 OK` with the wrong content. [Diagnose the browser error](docs/failed-to-fetch-dynamically-imported-module.md).

AssetCarry takes **the previously deployed build** and **the new build**. It creates a **new folder to deploy** with today's pages and both versions of the JavaScript and CSS files your tabs may still request.

![Output from the local deployment test showing a missing chunk return 404, an SPA fallback return 200 with HTML, and both builds verify after staging.](docs/images/deployment-demo.png)

*Output from the [local deployment test](#reproduce-the-failure-locally).*

[![CI](https://github.com/terryuuang/assetcarry/actions/workflows/ci.yml/badge.svg)](https://github.com/terryuuang/assetcarry/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/terryuuang/assetcarry)](https://github.com/terryuuang/assetcarry/releases/latest)
[![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

## Quick start

Version 0.5.1 improves CLI input validation, repeated cache directives, and error reporting for missing output parents. See the [changelog](CHANGELOG.md) for regression coverage.

Have two builds ready: `previous-dist/` is the build you're currently serving, and `dist/` is the build you want to publish. The CLI requires Node.js 22 or newer.

```sh
npm install --global https://github.com/terryuuang/assetcarry/releases/download/v0.5.1/assetcarry-0.5.1.tgz

assetcarry stage --previous previous-dist --next dist --out release
```

Deploy **`release/`**. Keep the original **`dist/`** from each successful deployment as your next comparison input, so old assets age out when you stop including that build. Use `assetcarry check --previous previous-dist --next dist` to preview which files would disappear before staging.

Pass `--assets _astro` for content-hashed assets under `_astro/`, or repeat it for several directories. The default is `assets/`, which matches a typical Vite build. Use directory paths relative to the build root and omit trailing slashes. Select directories containing immutable, cache-busted assets, including lazy chunks. Paths outside those directories always come from the candidate.

```sh
assetcarry stage --previous previous-dist --previous older-dist --next dist \
  --assets assets --max-bytes 5242880 --out release --json
```

Here the added files can total up to 5 MiB. Identical files shared across several builds count once. If the same URL would serve different bytes across releases, fix the asset naming and build again. AssetCarry reports the conflict and refuses to stage it.

### Angular application builds

With Angular's application builder, production output can put hashed files such as `main-W6ECO5XM.js` and `chunk-TX3GZPNK.js` directly under `dist/<project>/browser/`. Use `--preset angular` with production builds that set `outputHashing` to `all` or `bundles`.

```sh
assetcarry check --preset angular --previous previous/browser --next dist/my-app/browser
assetcarry stage --preset angular --previous previous/browser --next dist/my-app/browser --out release
assetcarry verify --preset angular --build previous/browser --build dist/my-app/browser \
  --base-url https://preview.example.com/ --expect-404 chunk-00000000.js
```

The preset selects filenames with an eight-character hash suffix. It covers JavaScript and CSS at the browser output root and fingerprinted files in the default `media/` directory. Files such as `index.html` and `ngsw-worker.js` come from the candidate build during staging. Add `--assets DIR` if your build also has an immutable asset directory. With the GitHub Action, set `preset: angular` alongside the `previous` and `next` directories.

The `check` and `stage` commands also catch same-name files that acquire different bytes after a toolchain upgrade, such as the [Angular CLI debug ID and SRI case](https://github.com/angular/angular-cli/issues/34674). A conflicting URL requires a new asset name or another deployment strategy before it can be safely reused across releases.

## Verify a preview deployment

Upload the staged build to a preview environment, then check the old and new assets through the same URL paths the browser will use.

```sh
assetcarry verify --build previous-dist --build dist \
  --base-url https://preview.example.com/my-app/
```

Use the site's real URL prefix, such as `/my-app/` on GitHub Pages. `verify` downloads the selected assets and compares their SHA-256 digests with the local builds. It also checks the MIME type of JavaScript and CSS. A missing file, HTML fallback, wrong MIME type, different bytes, redirect, or network failure fails the check.

In GitHub Actions, run the same command after the preview deploy step, once the host marks it ready. If the CLI is not installed in the job, invoke it directly with the same release package shown [below](#deploy-from-ci). Use `--json` to capture the failing file paths and reasons in machine-readable form.

### Check caching and missing-file routing

Use these optional checks if the site should cache hashed files for a year, revalidate its HTML, and return 404 for missing files under `assets/`.

```sh
assetcarry verify --build previous-dist --build dist \
  --base-url https://preview.example.com/my-app/ \
  --check-cache --min-max-age 31536000 \
  --expect-404 assets/missing-canary.js
```

`--check-cache` checks the visible `Cache-Control` response header. Selected assets must declare `immutable` and a browser `max-age` of at least `--min-max-age` seconds (default 1), without a conflicting `no-cache` or `no-store` directive. The HTML at the base URL must be revalidated or uncached. `--expect-404` accepts build-relative paths that match your asset directory or preset. You can repeat it to test several paths. It catches rewrites that return the app shell with HTTP 200 for a file that should be missing. These probes cover the configured URL and asset paths. CDN-specific cache headers, compression policy, and other HTML routes can be tested separately.

## Reproduce the failure locally

![Chrome recording of a real Angular deployment test. An open tab requests the old reports chunk and gets HTTP 404. After staging the release with AssetCarry, the same request returns HTTP 200 and the report opens with zero tab reloads.](docs/images/chrome-deploy-demo.gif)

The recording uses two Angular production builds. The same Chrome tab retries the same chunk URL after AssetCarry restores the old file. Run the dependency-free demo below to reproduce the deployment behavior locally.

```sh
git clone https://github.com/terryuuang/assetcarry.git
cd assetcarry
npm run demo
```

The demo starts a local server, swaps two builds, and reproduces both a 404 and a misleading 200 from an SPA fallback. It then stages the release and verifies that both generations of chunks are served with the expected bytes. The [two fixture builds](examples/) include a browser button that lazy-loads their corresponding gallery module.

## Deploy from CI

Make a previous **raw** production build available to the deploy job, for example by extracting an artifact stored by your most recent successful production deploy. After building your candidate, add the AssetCarry Action before your usual upload.

```yaml
- name: Retain chunks from the previous deployment
  id: carry
  uses: terryuuang/assetcarry@v0.5.1
  with:
    previous: previous-dist
    next: dist
    out: release
    max-bytes: '5242880'
```

Pass `${{ steps.carry.outputs.output-dir }}` to the upload step. The action also sets `retained-files` and `retained-bytes`. Use a YAML multiline value for `previous` or `assets` to specify more than one directory. The action uses the GitHub runner's Node.js runtime, so it works without an npm install step. Other CI systems can use the CLI directly:

```sh
npm exec --yes --package=https://github.com/terryuuang/assetcarry/releases/download/v0.5.1/assetcarry-0.5.1.tgz -- \
  assetcarry stage --previous previous-dist --next dist --out release --max-bytes 5242880
# Upload release/ to your host. Archive dist/ after the deploy succeeds.
```

On your first deployment, upload and archive the candidate directly. For later deploys, the output directory must be fresh and outside the source builds. Keep inputs fixed throughout the command, and upload the output only after the command succeeds.

| Exit code | Meaning |
| --- | --- |
| `0` | The selected previous assets are already present, or staging succeeded. |
| `1` | `check` found old asset paths to retain. |
| `2` | Invalid arguments, unsupported inputs such as symlinks, or an I/O error. |
| `3` | A path collision or different bytes at the same path. |
| `4` | Added bytes exceed `--max-bytes`. |
| `5` | One or more deployed assets failed `verify`. |

`--json` writes a versioned report for exit codes 0, 1, 3, 4, and 5. See the [report fields](docs/report.md) for CI integrations.

## Scope

AssetCarry works with complete local build trees and keeps existing asset URLs. It compares files in the selected directories, regardless of whether a particular chunk is currently in use. It assumes each build is deployed at the same URL prefix and the host serves the contents of the staged directory. Changes to URL prefixes, CDN cache rules, offline behavior, or API compatibility require separate handling. Retain as many original builds as your open-tab and cache window needs. For background, see [Cloudflare's guide to version skew](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/).

See [CONTRIBUTING](CONTRIBUTING.md) to run the tests or share a deployment scenario. [MIT License](LICENSE).
