### Added

- **`tg contacts list kind:`** (cli-core#3907): `kind:bot`, `kind:service`, `kind:organization` or `kind:person`, and
  `-kind:person` for all but people. Bots, service accounts and organizations stay in your contacts, and the person
  lane of `search all` no longer takes them for the person a question names.
- **`tg import` marks bots and service chats.** A bot's chat is marked a bot, as a sync marks it. Telegram's service
  notifications (777000), Replies and Verification Codes are marked service chats; a sync marks 777000 too. A store
  imported before this release gets the bot and 777000 marks at the next sync of the chat list. Replies and
  Verification Codes keep no mark there, since a second import does not rewrite a chat the store already has.

### Fixed

- **`tg contacts list` while connected lists all your private chats again** (cli-core#3907). After reading one
  chat on a fresh install, it listed only that person. It now always takes the list from Telegram and adds the
  stored aliases. `name:`, `kind:` and the other queries still read the store.
