### Fixed

- **`session end` forgets a session Telegram has already ended.** It failed with `login.revoked` and kept the session
  file, however often it was run.
- **`session start` is kept in `runs`.** A successful login was missing there, and the `run_id` in its answer led nowhere.
- **`bot messages sync` says why the personal session could not help.** A login that had ended or a lost connection read
  as "no newest message number is known for this chat".
