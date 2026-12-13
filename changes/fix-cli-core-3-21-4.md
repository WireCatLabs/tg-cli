### Fixed

- **`tg <profile> search all` finds more for a plain sentence** (cli-core 3.21.4). A sentence with no question word is
  searched as a question, any of its words with the best match first, and a word also finds its spelling in the other
  alphabet. A private chat's hit says who wrote to whom (`direction`), a bot's message is marked `sender_is_bot`, and
  the next message of a big group shows under a hit only when it goes with it.
- Built on @wirecat/cli-core 3.21.4 (was 3.21.3).
