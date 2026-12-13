### Added

- **`--credential-storage file`** keeps the app keys in that file outright, on `setup`, `session start` or any other
  command; `WIRECAT_CREDENTIAL_STORAGE=file` does the same for every WireCat CLI on the computer.
  `--credential-storage keyring` (or the variable set to `keyring`) keeps them in the keyring only: a locked keyring
  is an error that asks to unlock it, and nothing is written to the file.

### Fixed

- **`tg <profile> setup` and `session start` work on a computer with no keyring**, such as a headless Linux board
  reached over SSH. They stopped at once on `keyring.unreachable`. Now the login goes on, the app ID and hash land in
  a private file beside the config (mode 0600), and one warning on stderr names the file. Setup's answer says where
  the keys are (`app_keys: "file"`, and an "App keys" row at a terminal).
