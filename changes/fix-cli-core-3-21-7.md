### Fixed

- **`search all` in `tg <profile> mcp serve` loads the meaning model once, not on every call.** Its notes, events and
  records lanes loaded the model again for each call. Now they share the server's warm model with the messages lane,
  in a child process that closes after 10 idle minutes. On a synthetic store, the calls after the first took
  365–570 ms each before and 54–91 ms after (cli-core 3.21.7).
- **A run that moves the shared store to a temp folder keeps tg's own state there too.** When `WIRECAT_STATE_DIR` or
  `MESSAGING_STORE` is in a temp folder and `WCTG_STATE_DIR` is not set, the run keeps its state in
  `<store folder>/tg-state` and says so on stderr, instead of writing into the owner's real tg folder.
