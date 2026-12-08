### Fixed

- **`import` takes a Telegram Desktop export of any size.** It refused a `result.json` over 256 MB and asked for the
  big chats one at a time. Now it reads the file as a stream, twice: first to check it, then to import it a batch at a
  time, so memory stays flat. A long import says how far it got every 10 seconds. A file that is cut short or is not
  valid JSON is refused with the byte where it breaks, before anything is written.
