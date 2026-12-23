### Fixed

- **`--button` puts the button under a bot's message.** `bot messages send` and `bot messages edit` left it out and
  reported success. `bot messages edit --no-buttons` takes the buttons off.
- **A bot's write whose answer cannot be read is an unknown outcome, not a failure.** An answer that is not JSON, or has
  no result, was journaled as failed or ended in an internal error, and a repeat could send the message twice.
- **A bot's delete that stops part way names the messages that are gone** in `details.deleted`, not only how many.
- **A message the bot sent is marked as its own** (`outgoing: true`) in the answer and in the local copy. It had no mark.
