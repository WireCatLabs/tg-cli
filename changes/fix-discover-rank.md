### Fixed

- **`discover messages` shows a reposted text once.** Posts with the same text (case and spacing aside, first 200
  characters) are one row, with `copies` and `copy_chats` saying how often and in how many chats it was posted. A
  channel that repeats one ad no longer counts as many matching posts in `discover chats`.
- **`discover messages --online` reads more of a free search.** Telegram does not count later pages against the
  quota, so up to 3 pages are read while they bring new texts. The quota line now shows Telegram's count after the
  search, or says that it was counted before it.
- **`discover chats` keeps `@names` that may be people below real chats.** A bare `@name` from your chats, or one
  seen only on a preview page, is listed last with `maybe_person: true` until a preview or Telegram shows it is a
  chat, and gets a preview or a lookup only when nothing else is left. "Next to the topic" now means in the same
  line and close to the name, not anywhere in a long message.
- **A name seen on a preview page says so.** Its `sources` show `mentioned_on_preview` or `forwarded_on_preview`, its
  `why` names the page, and a match on the username reads `username has …` instead of `title has …`.
- A chat left since an earlier run is offered again, chats imported from an export count as joined, and `_` or `%`
  in a short search word is matched as a letter.
