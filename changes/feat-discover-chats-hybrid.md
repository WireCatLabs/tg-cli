### Added

- **`discover chats` ranks chats by what they are about as well as by words.** With the e5-small model downloaded, a
  profile of each chat (title, description, its 5 newest kept posts, minus ads pasted into other chats) is embedded on
  this computer, and the order by words and sources is joined with the order by meaning (reciprocal rank fusion, as
  `discover messages`). A chat near the topic is listed even when its words differ, and a chat the owner's chats name
  for other reasons drops out of the top. On six of the owner's topics a blind judge found 102 of 120 chats in the top
  20s on the topic, against 82 before. Each result has `similarity`, and `score` is then the joined score. Without
  the model the chats are ranked as before, and `tg` says so on stderr and in `missing`.
- **Each `discover chats` result says whether a stranger may post there.** `posting` is `restricted` when the chat's
  description or pinned message forbids ads or self-promotion or sells them through an admin, `allowed` only when the
  rules say so outright, and `unknown` otherwise. `posting_rule` quotes the words. A channel is `restricted`. The
  pinned message of a group among the best candidates is read with one more paced call, without joining.
