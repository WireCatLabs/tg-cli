### Fixed

- **The agent skill no longer claims every Telegram question.** Its description keeps syncing, sending, changing
  and setting up for tg, and says to find or read what was said with `wcat search all` first, even when the question
  names Telegram; tg's own search and reads are the fallback when wcat is not installed.
- **A stored read with no session answers from the local store**, as with `--offline`, and says so, instead of
  failing on the sign-in. tg moves to cli-core 3.10.1 and cli-base 3.2.3, which also stops the crash when two
  cli-base copies share one npm tree.
