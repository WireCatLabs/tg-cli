### Fixed

- **`chats list --all` no longer misses a chat that gets a message while the list is read.** Such a chat jumped above the
  page being read, was missing from the list and was marked as left; `store clear --left` then deleted its stored
  messages. `tg` reads the top of the list once more at the end, one more request for an account with 100 chats or more.
  The same went for `inbox` and for `chats list --limit` past the last chat. A chat marked by mistake loses the mark at
  the next list that shows it.
