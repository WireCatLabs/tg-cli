### Added

- **Round videos have their own kind, `video_note`.** A sync and a Telegram Desktop export save them so, not as
  `video`, and with cli-core's matching change `messages transcribe` and `--transcribe` hear what was said in them.
  Round videos synced before keep `video` until the chat is synced again.
