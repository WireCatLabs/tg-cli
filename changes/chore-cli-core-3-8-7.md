### Security

- **cli-base 3.1.7** (was 3.1.4), whose cross-spawn 7.1.0 is past GHSA-ghv9-86vm-4v8m (critical), and **cli-core
  3.8.7** (was 3.8.4). The release audit installs the packed package with npm, where a pnpm override does not reach.
