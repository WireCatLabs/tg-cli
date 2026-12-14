### Added

- **`tg store compact` gives the shared store's free pages back, and `tg serve` compacts it weekly at night.**
  `--dry-run` says what it would free and the disk it needs; `--keep-copy` keeps the old file. It refuses while another
  process has the store open or when the copy would not fit. The shared setting `store_compact: off` turns the night
  compact off, and `store info` shows the last one as `compact`. No store migration (cli-core 3.22.2).

### Fixed

- **Schedule and serve units survive a Node or package-manager upgrade.** A unit named the versioned Node and package
  folders, which the next upgrade removes, and then failed before tg ran. It now starts the installer's program link
  on PATH; a serve unit left by a removed install is pointed at the one running now (cli-core 3.22.2).
