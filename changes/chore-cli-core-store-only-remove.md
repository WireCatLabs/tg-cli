### Fixed

- **`tg <profile> account remove` removes a profile that only the shared store knows.** A run with tg's folders moved
  could leave a profile's account and messages in the store with no settings behind, and `account remove` answered
  "no profile … on this computer". Now `--delete-data` deletes that account's data and forgets the profile,
  `--keep-data` only forgets it, and `--dry-run` shows how many chats and messages the store holds of it. Nothing is
  signed out and no saved sign-in is touched. When a profile is in neither place, the error names the profiles here
  and those only in the store.
- **A run with tg's folders moved no longer writes into your real store.** With `WCTG_STATE_DIR`, `WCTG_CACHE_DIR` or
  `WCTG_CONFIG_DIR` set but no `WIRECAT_STATE_DIR` or `MESSAGING_STORE`, tg keeps its own store in the moved folder
  (`wirecat-store`) and says so on stderr. Set `WIRECAT_STATE_DIR` to choose the store yourself.
- **The failing-schedule warning names the schedule's own profile.** `tg bench chats list` pointed at
  `tg bench schedule list` for a failing full-sync of `personal`; it now says `tg personal schedule list`.
