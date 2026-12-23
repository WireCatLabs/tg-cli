### Fixed

- **A message without text sent to a bot is kept with what it holds.** `bot watch` kept a sticker, a contact card, a
  place, a poll, a round video, a story, a die, a game, an invoice or a checklist as an empty message, and Telegram sends
  a message only once. A place now has its coordinates, a contact card its name and numbers, a poll its question and
  answers. A kind `tg` does not read is kept with its name, such as `[new_chat_title]`.
- **A bot's copy names who wrote a forward, the topic of a message, and the channel or group a message was sent as.**
  A forward had no origin, and a channel's post in a group had Telegram's stand-in user as its sender.
