### Added

- **`discover searches` saves discover topics and runs them together.** `create`, `list` and `delete` keep named
  topics in discovery.db; `run` ranks the kept posts for each, as `discover messages` does, only posts since
  `--since-time` (7 days by default), and lists a post two searches find once. `run --new` lists only posts no earlier
  `--new` run listed, a repost of the same text included, for a scheduled daily list. `run --online` also asks
  Telegram's post search, free searches only and never Stars, for at most `--max-searches` topics a run, the ones asked
  longest ago first, `--max-pages` pages each, and stops asking at the first search the quota does not cover.
