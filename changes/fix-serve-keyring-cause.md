### Fixed

- **`tg serve` ends at once, saying why, when it starts with no session bus.** Run from cron or ssh with no
  `DBUS_SESSION_BUS_ADDRESS` and no `$XDG_RUNTIME_DIR/bus`, or with the bus `disabled:`, it waited forever for a
  keyring no unlock could reach and said to log in to the desktop. Now it ends with `serve.no-session-bus` and names
  the missing variable (cli-core 3.22.9).
- **A serve waiting for the keyring keeps one failed run, not one per look.** Each look wrote a failed-run record, up
  to 288 a day at the 5-minute cap (cli-core 3.22.9).
