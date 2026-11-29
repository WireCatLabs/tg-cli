### Fixed

- **A global install runs no install script, so pnpm and npm have nothing to ask you to approve.** tg no longer
  depends on `@mtcute/node`, which pulled in the native `better-sqlite3` and its build script. tg never used it: its
  session lives in the runtime's own SQLite. tg's own postinstall is gone too. `tg skill install --for all` puts the
  agent skill in place, and the Windows installer still sets up PATH. `TG_INSTALL_AGENT` no longer does anything.
- **pnpm is the first install command in the docs**, `pnpm add -g @wirecat/tg-cli`, with npm as the alternative. pnpm
  shares one copy of each package between all WireCat tools.
