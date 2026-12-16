# Fix “Failed to fetch dynamically imported module” after a deploy

You deploy a Vite, Astro, or Webpack site. A tab opened before the deploy tries to load a route for the first time. The route still points at an old JavaScript chunk, so the page fails to load. Depending on the browser and bundler, you may see `Failed to fetch dynamically imported module`, `Importing a module script failed`, or `ChunkLoadError`.

Find the failing request in the browser's Network tab. The response helps distinguish a missing asset from an incorrect server response.

| What the request returns | What to investigate |
| --- | --- |
| `404` or `410` for an old URL | Confirm the prior deployment emitted that exact path. Carry the previous immutable asset into the new deployment. |
| `200 text/html` for a `.js` or `.css` URL | The host may be substituting the SPA homepage or an error page. Check that the asset is in the deployed folder and that the base path and rewrite rules preserve asset URLs. |
| `200` with the wrong JavaScript or CSS MIME type | Fix the host's content types for those extensions. |
| `200` with different bytes at a previously used URL | Check whether a CDN or origin serves a different object at that path. If the bytes changed between builds, publish the changed file at a new URL. |
| Requests fail in fresh tabs too | Check both builds and make sure the site's public URL prefix matches the paths in the build. |

## Check your preview before promoting it

Keep the raw build that was deployed previously and the raw build you are about to deploy. Stage both generations with AssetCarry, upload the result to your preview host, and then verify the deployment.

```sh
npm install --global https://github.com/terryuuang/assetcarry/releases/download/v0.5.0/assetcarry-0.5.0.tgz

assetcarry stage --previous previous-dist --next dist --out release
# Upload release/ to your preview host before running verify.
assetcarry verify --build previous-dist --build dist --base-url https://preview.example.com/app/
```

Choose `--assets _astro` if your build uses `_astro/`. For Angular production builds with hashed files at the browser output root, use `--preset angular` with the browser build paths. For GitHub Pages project sites, include the repository prefix in `--base-url`. The command tests the site from the runner's network location. It checks the deployed assets on the selected paths, while app-specific behavior such as Service Worker state, browser extensions, API compatibility, and routing requires browser tests.

For example, the local reproduction reports an SPA fallback like this:

```text
0/1 asset(s) verified at http://127.0.0.1:8080/
  ! "assets/gallery-8a17c2.js": html-instead-of-asset (HTTP 200 "text/html")
```

To fail CI when the rewrite still serves HTML for missing assets, add `--expect-404 assets/missing-canary.js`. If the host should also serve different cache headers for HTML and hashed assets, add `--check-cache --min-max-age 31536000` to enforce a one-year minimum for the asset paths.

Run `npm run demo` from a checkout to reproduce the failure and see the staged build pass. Background: [Vite troubleshooting](https://vite.dev/guide/troubleshooting) · [Cloudflare Pages SPA fallback](https://developers.cloudflare.com/pages/configuration/serving-pages/#single-page-application-spa-rendering).

[Back to AssetCarry](../README.md)
