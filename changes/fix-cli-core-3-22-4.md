### Added

- **`tg search all` reranks its first 50 messages when the reranker model is on disk.** The mMARCO cross-encoder that
  `tg search messages --discover` already uses reads the question with each of the first message hits, and the merge
  with notes keeps its order. On 19 real questions where it changed the page, an agent's answer was right by both
  judges in 35 of 38 sessions with it and in 14 of 21 without
  ([cli-testing #561](https://github.com/WireCatLabs/cli-testing/pull/561)). It adds about 0.2-0.3 s to a one-shot
  search: the model loads in its own process and scores while the other sources are searched. `--no-rerank` keeps
  the old order for one search, `search_reranker: off` for good. While the model is missing, the order stays as
  before and stderr names the download command.
- **`tg models download <embedding model>` also fetches the reranker** (`mmarco`, 136 MB, or the model
  `search_reranker` names; none when it is `off`) (cli-core 3.22.4, cli-base 3.8.2).
