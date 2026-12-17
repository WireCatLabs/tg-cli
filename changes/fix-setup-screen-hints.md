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
- **`tg serve` runs when setup turned changes off.** After setup was answered "no" to changes (`writes.all off`), or
  with `writes off` for one tool, `tg serve` exited 5 with `permission.ceiling`, so a server set up read-only never
  kept new messages while `tg messages sync` did. serve only listens and keeps what arrives on this computer, so it now
  runs. An automatic reply is still sent only while `replies.send` is `allow`, so the switch still stops every one,
  and `deny messages` still stops serve.
- **`tg search all` shows the answer that comes a few messages after a hit.** `later` showed one next message, and
  only under the first 5 hits. It now reads the next 5 messages of the chat under each of the page's first 20 hits, so
  an answer that follows the question without its words is on the first page. A page is about 2.5 times as many
  tokens.
