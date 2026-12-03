### Fixed

- **tg reads the shared local store again after another WireCat tool moved it to version 89.** It used to stop with
  "can't read storage (schema 89)". tg moves to cli-core 3.12.2 and cli-base 3.2.5. Shared syncs under `--json` now
  print their progress to stderr for WireCat Desktop, and `tg doctor` prints a line on stderr, with the command that
  fixes it, when the guide for agents is not installed.
