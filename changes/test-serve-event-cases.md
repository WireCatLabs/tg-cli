### Fixed

- **An old copy of a message that Telegram sends again no longer undoes an edit or brings a deleted message back**
  (cli-core 3.22.15). After a reconnect or a restart Telegram may repeat updates, and `tg serve` and `tg watch` took
  each one for a fresh read. A message the store marked deleted by mistake now comes back only when it is read again
  (`tg personal messages list`).
- **Deleting a message works on Node 26.14** (cli-core 3.22.15). That Node refused a large number SQLite hands back
  after a deletion, so the store undid the write and the message stayed. Nothing changes on Node 22 and 24.
- **A `tg personal schedule` timer finds Node under mise or nvm** (cli-core 3.22.14). The systemd unit or launch agent
  started npm's link with no PATH that holds Node, so every run failed with status 127. A timer written before gets the
  PATH at the next `tg` command outside a scheduled run.
- **`tg search all` finds a document edited after the period it records, and shows every row of that period**
  (cli-core 3.22.13, 3.22.14). A sheet of payments edited in October dropped out of a question about July to September.
