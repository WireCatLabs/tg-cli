### Added

- **An optional LanceDB backend for search by meaning: `tg <profile> config set vector_backend lancedb`** (cli-core
  3.21.3). The default stays `sqlite`, the int8 index inside the store, and a default install downloads nothing new.
  Choosing `lancedb` downloads the pinned LanceDB engine once (90–143 MB for the platform) and copies the vectors into
  `vectors.lance/` beside the store; every tool that shares the store then searches through it. The int8 index keeps
  answering whenever that copy is missing, behind or broken, so search never fails on it. `config set vector_backend
  sqlite` goes back. An Intel Mac is refused. The store version does not change.
- Built on @wirecat/cli-core 3.21.3 (was 3.21.2).
