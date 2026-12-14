### Fixed

- **`discover messages` ranks a copied text lower.** A row's score is divided by `1 + log2(copies)`, so an ad posted
  dozens of times no longer comes first over real posts.
- **`discover chats` lists off-topic chats from your own chats last.** A chat that only your chats name, with no
  topic words in its title, username, description or kept posts, comes after every chat that has them, with
  `off_topic: true` and a line in `why`.
- `bin/release` stops with "run pnpm install first" in a clone without dependencies, instead of failing halfway.
