### Fixed

- **A `tg` MCP entry installed with pnpm survives the next upgrade.** `tg <profile> mcp add codex` (or
  `claude-code`) and `tg <profile> mcp config` named the script inside a folder for one exact tg version
  (`…/pnpm/global/5/.pnpm/@wirecat+tg-cli@<version>_…/`). An upgrade or `pnpm store prune` removed it, and the
  client could no longer start the server. The entry now names `…/pnpm/global/5/node_modules/@wirecat/tg-cli/…`, the
  link pnpm moves to each new version. Run `tg <profile> mcp add <client>` once to rewrite an entry. `tg upgrade`
  still lists the MCP sessions that run the old version. tg moves to cli-core 3.14.0.
