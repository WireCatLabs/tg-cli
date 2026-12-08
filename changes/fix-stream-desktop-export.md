### Fixed

- **`import` takes a Telegram Desktop export of any size.** It refused a `result.json` over 256 MB and asked for the
  big chats one at a time. Now it reads the file as a stream, twice: first to check it, then to import it a batch at a
  time, so memory stays flat. A synthetic 687 MB export with 876,000 messages imported in 6 minutes at 574 MB peak
  memory, with the same rows as the old reader gave for the same export in four parts. A long import says how far it
  got every 10 seconds, and runs as a long command: 5 minutes by default, so give a full archive `--timeout 30m`. A
  run cut short keeps what it saved, and the next run goes on from there. A file that is cut short or is not valid
  JSON is refused with the byte where it breaks, before anything is written.
