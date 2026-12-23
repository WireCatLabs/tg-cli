### Fixed

- **`account remove --delete-data` deletes the account's rows in `discovery.db`** and names the file in its answer: saved
  searches, reported posts, where it saw a chat, and call counts. They stayed, and nothing said so. `--keep-data` keeps
  them and names them too.
