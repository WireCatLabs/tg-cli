### Fixed

- **The agent skill now starts only for requests about Telegram**: a named Telegram chat or contact, a message there,
  a send or change, setting up or syncing Telegram. It no longer claims every question the chats might answer, so an
  agent asked "what did Alex say about the contract" without naming a channel goes to WireCat's search across all
  sources instead of searching only Telegram. The skill no longer points at notes, Drive documents or mail.
