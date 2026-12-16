# Contributing

To report a problem, share the AssetCarry version, your Node version and platform, the command, and a small example of the two build trees. An example directory with a few generated files is enough to reproduce most path or staging issues.

```sh
npm ci
npm test
npm run demo
npm pack --dry-run
```

The CLI uses only Node built-ins. Keep deploy inputs reproducible in tests. For changes to stdout or exit codes, update the command help and the JSON report documentation together.
