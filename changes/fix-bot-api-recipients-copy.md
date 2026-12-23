### Changed — may break callers

- **The bot's recipient list covers `bot api` calls that name a person by `user_id`, and `transfer-gift`.** With a list
  set, `send-gift --user-id` or `verify-user` reached anyone. They now exit 7 for a person who is not on the list;
  `tg <bot> bot recipients add user:<id>` allows one. The journal names the person.

### Fixed

- **A person on the bot's recipient list as `user:<id>` can be reached by `bot api --chat-id <id>`.** It was refused.
- **What `bot api` sends, edits or deletes is in the bot's local copy**, as with `bot messages`. `bot messages list` and
  search did not show it.
