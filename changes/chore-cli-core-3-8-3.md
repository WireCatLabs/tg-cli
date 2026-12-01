### Fixed

- **Commands that only read the local store open it read-only.** `tg tasks list`, `tasks related`, `tasks categories`,
  `tags list`, `store status`, `conversations list`, `mentions list`, `searches list`, `config show` and the other
  local reads opened it writable. On a store an older build left behind, each one upgraded it and built indexes first,
  also when sent to `tg commands --serve`. They now read the store as it is; `tg store migrate`, a sync or a command
  that writes does that work. Built on @wirecat/cli-core 3.8.3 (was 3.6.0).
