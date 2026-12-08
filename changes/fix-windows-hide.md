### Added

- **Write switches.** `tg config set writes off` stops tg's writes, `tg config set writes.all off` stops every
  WireCat tool's. Both cap every profile, for the owner, scripts and agents alike. Turning one on works only at a
  terminal or from WireCat Desktop. `config show` lists both under `store_settings`. From cli-core 3.17.

### Fixed

- **No console windows flash on Windows.** tg's own link opener and every process cli-core starts now run hidden,
  and scheduled tasks start through a hidden launcher (cli-core 3.16.5). The browser still opens.
- **A refused write names its fix.** The refusal holds the line the owner runs, with the real profile, and says an
  agent shows it and does not run it. From cli-core 3.17.
