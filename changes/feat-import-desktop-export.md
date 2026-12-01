### Added

- **`tg <profile> import <result.json>`** loads a Telegram Desktop JSON export, a full one or one chat's, into the
  profile's local store, keyed as a sync keys chats and messages: a second import or a later sync adds no copies, and
  what the store already holds is left as it is. Chats the account had left are marked left. Service messages are
  skipped, attachments are named and never copied, and `--dry-run` counts what it would add and skip.
  Writing asks for `--yes` (`permissions.store.import`, `ask` by default).
