### Fixed

- **A `tg serve` unit installed with pnpm survives the next upgrade.** pnpm 11's `tg` launcher runs tg from a folder
  named for one exact version (`…/pnpm/global/5/.pnpm/@wirecat+tg-cli@<version>_…/`), and `tg <profile> server
  install` wrote that folder into the unit. An upgrade or `pnpm store prune` removed it, and the service failed. The
  unit now names `…/pnpm/global/5/node_modules/@wirecat/tg-cli/…`, the link pnpm moves to each new version. Run
  `tg <profile> server install` once to rewrite the unit. tg moves to cli-core 3.13.1.
