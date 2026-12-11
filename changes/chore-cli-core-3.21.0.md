### Added

- **`tg messages sync --dry-run` prices `--all`, `--since-time` and `--last`** (cli-core 3.21.0). It sums every stored
  chat `--all` would read, lists the ten biggest, and names what the run leaves out: big groups, chats read only to
  the history window's start, muted chats, and chats with nothing stored to price by. Still from the store alone, no
  request to Telegram.

### Changed — may break callers

- **`tg search all` names only the coverage that can change its answer** (cli-core 3.21.0). Beside hits, a `missing`
  coverage entry is given only for an account the hits come from, or one `--source` named, whose held period misses
  the period asked. On an empty answer every account that holds something is still named. `meta.accounts` still names
  every account searched. A chat synced in part gets the gap `part` instead of the whole account reading as `before`.

### Fixed

- **`tg chats list <word>` finds a chat by its title in one call** (cli-core 3.21.0). A bare word means `title:`, and
  online the query is answered from the local store instead of refused, so `--offline` is no longer needed.
  `meta.as_of` and `meta.stale` say how old the stored chat list is; `tg chats list --all` refreshes it.
- **`tg search all` is faster on a big store** (cli-core 3.21.0): counting organization members and mapping mail hits
  no longer re-read what they already have.
- WordPress authors, tracker users and code actors are people on their own timelines, a CRM sync links its own user to
  you, you are never your own contact, and a Telegram person you only wrote to is no longer a stranger (cli-core 3.20.7
  to 3.20.12).
- Built on @wirecat/cli-core 3.21.0 (was 3.20.6). The store moves to version 94 on the first run; the step is one way.
