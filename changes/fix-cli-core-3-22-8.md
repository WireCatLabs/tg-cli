### Fixed

- **`tg serve` waits for a locked keyring instead of exiting.** Right after a reboot, or with the keyring locked, serve
  could not read the profile's sign-in and exited; its unit restarted it every 30 s, hit the start limit after 10
  minutes and left it down until someone started it by hand. Now serve stays up, logs once that it waits, looks again
  after 30 s, doubling to 5 min, and connects by itself once the keyring is unlocked. `tg <profile> server status`
  shows `waiting` meanwhile. A revoked login still ends serve as before (cli-core 3.22.8).
- **A cold `search all` reads less for its words lane, and finds a private chat named in the question across every
  account it reads.** A `from:me` search with words went from 2.4 s and 194 MB to 0.36 s and 55 MB on the owner's
  store, with the same page. No store migration (cli-core 3.22.8).
