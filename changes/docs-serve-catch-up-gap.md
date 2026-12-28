### Fixed

- **`tg serve` finds messages missed while it was down even when a later one was saved.** A `tg personal watch` run in
  between, a failed save, or a gap Telegram calls too long left the newest message held and the ones before it missing,
  and the catch-up on start skipped the chat. It now reads each chat back to where its history was last read without a
  gap, within the same limits: 7 days, 500 messages a chat, 5 minutes in all.
