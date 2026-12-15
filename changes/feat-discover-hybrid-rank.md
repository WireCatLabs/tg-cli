### Added

- **`discover messages` ranks the kept posts by meaning as well as by words.** With the e5-small model downloaded,
  the word ranking and a ranking by meaning are joined (reciprocal rank fusion), and a post near the topic in meaning
  is listed even when it has none of its words. On six lead searches it put 12 different posts from people who need
  such a tool into the first ten results, against 8 by words alone. Each post is embedded once and its vector kept in
  discovery.db. Each result has `similarity`, and `score` is then the joined score. Without the model the posts are ranked by words alone, and `tg` says
  so on stderr and in `missing`.
