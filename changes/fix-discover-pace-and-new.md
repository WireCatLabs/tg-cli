### Fixed

- **`discover` keeps to the profile's one pace.** It asked Telegram while a wait held the profile's other commands, and a
  long wait it met itself did not hold them. Now its calls take their turn with the rest, and a wait counts for all.
- **`discover searches run --new` marks posts as listed after it prints them.** When printing failed, the posts were
  never listed again.
