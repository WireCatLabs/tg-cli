### Fixed

- **A search no longer writes to the store** (cli-core 3.4.1, was 3.4.0). `search messages` and `search all` stored
  what Telegram's own search found. Now a find the store lacks is shown first, tagged `· server` on its line
  (`found_in: "server"` in `--json`), and is not kept. The answer names the command that stores it.

### Added

- **`tg <profile> messages sync --query <query>`** stores what Telegram's search finds for a query, the way the search
  stored it before.
