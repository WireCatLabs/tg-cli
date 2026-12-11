### Fixed

- **`tg search` by meaning reads about a quarter of the bytes** (cli-core 3.21.1, store version 95). The vector index
  keeps one byte per dimension instead of a float, and the nearest 200 candidates are scored again by the full
  vectors, so the answers stay the same while a cold search reads about 70 % less (on 438,892 real message vectors:
  3.1 → 1.3 s cold, index 1.4 GB → 0.4 GB).
- **The store moves over by itself, one way.** On each run that writes, tg spends about 2 s filling the new index
  ("indexing the stored vectors … a few seconds in each run until done; search works meanwhile") while the old index
  keeps answering; then the old one is emptied. The file does not shrink; the freed space is reused. Older tg, max and
  wcat builds still open the store and search it by scan.
- **`tg messages list --brief` trims listed messages** (cli-core 3.21.1), not only search hits: 43 % fewer bytes per
  message in a pipe.
