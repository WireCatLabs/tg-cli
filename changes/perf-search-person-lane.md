### Fixed

- **Contacts and `tg search all` find the people you write to in private chats** (cli-core 3.20.5). Neither
  `tg import` nor a sync records who is in a private chat, so `contacts` listed nobody and the search's person lane
  never matched. A private chat with no members recorded now counts as its partner's. The contacts lookup costs 10–20 ms
  a word instead of 1.5 s on a large archive, and the GGUF embedding model stays loaded in the warm worker for
  10 minutes.
- **Fewer "database is locked" waits on a slow disk** (cli-core 3.20.3 and 3.20.4). Store writes commit with SQLite
  `synchronous = NORMAL`, and sorting people's kinds after an import no longer holds the write lock for seconds.
