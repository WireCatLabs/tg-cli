### Added

- **`tg personal setup --agent hermes` installs the skill for Hermes.** Hermes reads only its own folder unless told
  otherwise, so `codex` never reached it. `hermes` writes `~/.agents/skills` and adds that folder to Hermes's
  `skills.external_dirs`, as `tg skill install --for hermes` does; `all` still leaves Hermes's settings alone. With
  Hermes not installed, setup finishes, says why, and names `tg skill install --for hermes`.

### Fixed

- **Setup's questions say how to answer them.** The agent question says what a skill is (the instructions your agent
  reads to use `tg`) and which folder each answer writes, so one answer for Codex, Cursor and Gemini no longer reads
  like a limit. The language question says that several numbers are separated by commas or spaces and that Enter keeps
  the ticked ones (cli-core).
- **The installation page explains pnpm 12's "Packages awaiting approval: @wirecat/tg-cli skills".** The install has
  succeeded, approving is optional because `tg skill install` installs the skill anyway, and
  `pnpm approve -g @wirecat/tg-cli` approves it without the interactive list
  ([installation](../docs/installation.md#install)).
