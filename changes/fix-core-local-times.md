### Fixed

- **Times show in your own time zone, with the offset** (cli-core 3.9.0, cli-base 3.2.0). Text lines read `2026-01-15 00:30 +01:00`
  instead of a bare UTC time, and `--compact` rows print the whole date with its year and offset, not `06-10 12:33`.
  A `--json` answer keeps every UTC field and adds `<field>_local` beside it, such as `reacted_at_local` in
  `reactions list`, `since_local` and `until_local` in `stats chats official`, and `at_local` in `contacts context`.
- **`tg bot api --help` no longer lists all 185 commands**: it gives their count and points to
  `tg commands bot api`.
