### Added

- **`discover chats "<topic>"` finds public channels and groups this account is not in.** It ranks candidates from
  the links and forwards in your own stored chats (no request), Telegram's search by title and username, the public
  `t.me/s/<name>` previews of the best candidates, and the channels Telegram recommends next to them with their
  discussion groups. Each result says why it matched and which sources found it, and gives the command to read or
  join it; `discover` itself joins and sends nothing. What it finds is kept in `discovery.db` beside the store.
- **`discover messages "<topic>"` finds posts in those public channels**, with their `t.me` links. `--online` also
  asks Telegram's post search, checking the free quota first; a paid search runs only with `--allow-stars <max>`, and
  never for an agent over MCP.
- **`discover_pace` and `discover_daily_cap` settings** space `discover`'s calls to Telegram (3 seconds by default)
  and cap them a day (200). A wait from Telegram longer than a minute stops the run and says when to try again.
