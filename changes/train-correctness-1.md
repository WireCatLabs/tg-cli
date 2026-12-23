### Fixed

- **`tg serve` finds a gap that a later message hides** (cli-core 3.23.0). On start it read a chat back only when the
  chat list knew a newer message than the newest one held. Each chat is now read back to where it was last held without
  a gap, within the same limits: 7 days, 500 messages a chat, 5 minutes in all. The first start after the update reads
  more than before. A chat not read in full is named, and one whose later page failed no longer counts as caught up.
- **`tg serve` no longer counts as running after a crash or a reboot** when its process number went to another program
  (Linux, cli-core 3.23.0). It refused to start, and `tg server stop` refused too.
- **`tg server stop` no longer answers `stopped: true` while `serve` still runs** (cli-core 3.23.0).
- **A send stopped while `serve` was making it is an unknown outcome, not `cancelled`** (cli-core 3.23.0).
- **`tg messages sync` no longer records history as held when saving it failed** (cli-core 3.23.0). The lost page was
  never asked for again.
- **Messages read by time, by topic or as comments are kept in the local copy**, and so is a scheduled message sent now
  (cli-core 3.23.0).
- **Your own reaction and a group's new title are in the local copy at once** (cli-core 3.23.0).
- **`tg bot watch` keeps receipts, reactions and votes on the message**, and no longer confirms an update that it could
  not save (cli-core 3.23.0).
- **A deleted message leaves nothing it said in the local copy**: its quote, file names, links and reactions stayed
  (cli-core 3.23.0).
- **A schedule's run ends when its command ends, and one that could not start says why** (cli-core 3.23.0).
- **`tg store reset`, `restore` and `recover` no longer lose data** when they are stopped half-way or another program
  writes at the same moment (cli-core 3.23.0).
- **A Telegram outage is reported as one**, not as a locked keyring (cli-base 3.9.0).
