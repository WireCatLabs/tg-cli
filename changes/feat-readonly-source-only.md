### Changed — may break callers

- **`readonly` now stops only a change on Telegram, and `tg_read` runs what changes only this computer** (cli-core
  3.18.0, which this release adopts). `messages download`, `attachments download|extract|update`, `messages transcribe`, exports, tags, tasks,
  saved searches, contact notes and conversation links run under a `readonly` profile, and over MCP through
  `tg_read`. An agent client that offers only `tg_read` can now download attachments. `tg_write` refuses these
  commands and names `tg_read`. Sends, edits, deletes, reactions and other changes on Telegram stay refused, and so do
  `store reset|clear|import|restore`. `chats rules set|unset` run under `readonly` too, still behind
  `permissions.mcp.authority` for an agent. The skill and the MCP, permissions and remote pages say so.
- **`import` runs where `permissions.store.import` is `readonly`**, still with `--yes`: it only adds a Telegram
  Desktop export to the copy on this computer, so it is a read under the new rule and runs through `tg_read`. `deny`
  still refuses it.
