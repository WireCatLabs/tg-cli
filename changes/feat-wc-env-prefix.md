### Changed — may break callers

- **Rename `TG_*` to `WCTG_*`.** From this release tg reads only the `WCTG_` names (`WCTG_PROFILE`,
  `WCTG_CONFIG_DIR`, `WCTG_STATE_DIR`, `WCTG_CACHE_DIR`, `WCTG_API_ID`, `WCTG_API_HASH`, `WCTG_BOT_TOKEN`,
  `WCTG_PROXY`, `WCTG_TIMEOUT`, `WCTG_READ_ONLY`, `WCTG_NO_UPDATE_CHECK`, `WCTG_CAS_API_KEY`, `WCTG_MODELS_*`,
  `WCTG_EMBEDDING_*`); the old `TG_*` names do nothing. Rename them in your shell profile, scripts, cron jobs and
  systemd units. Schedules saved before keep running. If you installed the background service with `server install`,
  run it again, and restart a running `serve` or `mcp serve`.
