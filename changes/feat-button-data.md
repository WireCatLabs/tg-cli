### Fixed

- **`messages press` refuses the owner's one-time review buttons.** tg now hands cli-core what a callback button
  sends the bot, so cli-core can refuse a button meant for the owner's own hand (reason `press.owner-hand-only`).
  The data is never printed; data that is not UTF-8 text is left out.
