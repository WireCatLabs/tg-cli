### Fixed

- **A first import of a full archive no longer stops at 5 minutes.** `import` gets an hour by default, as a long
  command with its own limit (cli-core 3.17.7), so a 690 MB export (about 6 minutes) needs no `--timeout`. The owner's
  shared `long_command_timeout`, `TG_TIMEOUT` and `--timeout` still set another limit.
