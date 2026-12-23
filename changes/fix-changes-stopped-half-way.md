### Fixed

- **A change of several steps that fails half-way says what is done.** `chats create` could make a group, be refused
  when adding people, and report a failure without the group's id; a repeat then made a second group. The error now names
  the group and lists the finished steps in `details.done`. The same goes for `chats update`, `chats members remove`,
  joining a chat, replacing its link, a topic edit and the profile.
- **A post search paid with Stars is sent once.** After a server error from Telegram it was repeated until an answer
  came. Telegram's documentation does not say that a repeat is free, so the error is now `outcome_unknown`.
- **`messages comments` and `messages search --online` say that older ones remain** when a service or empty message is
  among the ones Telegram answered. They said there were no more.
