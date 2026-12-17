### Fixed

- **`tg serve` uses less memory after a large import** (cli-core 3.22.12). After new kind rules or a large import,
  serve's first upkeep worked out every person in the store at once and kept that high mark while it ran: on a
  synthetic store of 131,000 people serve grew from 139 MB to 506 MB. It now works through 5,000 people at a time, and
  the same store lifts it to 284 MB. The pass takes a few seconds longer.
- **`tg search all` finds a document's newer copy faster** (cli-core 3.22.12). Looking for a newer document under the
  same title read the whole body of every document written since, 20 times a page. It now reads the titles once a
  search: on 1,534 documents 6 ms instead of 0.44 s, with the same answers.
