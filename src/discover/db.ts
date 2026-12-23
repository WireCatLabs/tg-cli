import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { type CacheDatabase, openCache, type SqlValue, storePath } from "@wirecat/cli-core"
import type { ChatKind } from "./port.js"

/** Where an observation came from; each one keeps the query that found it. */
export type Source =
  | "own_chats"
  | "contacts_search"
  | "web_preview"
  | "recommendation"
  | "linked_chat"
  | "search_posts"
  | "mentioned_on_preview"
  | "forwarded_on_preview"

/** How the owner's chats named a chat: a t.me link, a bare `@name`, or a forward from it. */
export type NamedVia = "link" | "mention" | "forward"

export type EdgeKind = "recommendation" | "linked_chat" | "forward" | "link"

/** What is known about one candidate chat; a later source fills what an earlier one left out. */
export interface ChatFacts {
  telegramId?: string
  username?: string
  invite?: string
  kind?: ChatKind
  title?: string
  description?: string
  /** A group's pinned message, read for its posting rules; `null` when it has none any more. */
  pinned?: string | null
  members?: number
  joined?: boolean
  /** Telegram says the account left it. */
  left?: boolean
}

export interface StoredChat {
  id: number
  telegramId: string | null
  username: string | null
  invite: string | null
  kind: ChatKind
  title: string | null
  description: string | null
  pinned: string | null
  members: number | null
  language: string | null
  firstSeen: string
  lastSeen: string
  cardFetchedAt: string | null
  status: "candidate" | "joined" | "person" | "missing"
}

export interface Observation {
  source: Source
  query?: string
  /** Own chats only: messages and chats that mention it, the newest mention, and mentions next to the topic. */
  mentions?: number
  chats?: number
  lastMentionedAt?: string
  topicHits?: number
  via?: NamedVia
}

export interface StoredPost {
  chatId: number
  postId: number
  postedAt: string | null
  text: string
  views: number | null
}

/** At most this many posts a chat, none older than this: a preview is for ranking, not an archive (owner, v1). */
export const POSTS_PER_CHAT = 50

/** When two rows turn out to be one chat, the surer status wins: membership, then what Telegram named. */
const STATUS_WEIGHT: Record<StoredChat["status"], number> = { joined: 3, candidate: 2, person: 1, missing: 0 }
export const POSTS_KEPT_DAYS = 90

/** A post Telegram's post search returned for a topic; it is kept by when it was found, not by when it was posted. */
const IS_HIT = `EXISTS (SELECT 1 FROM post_hits h WHERE h.chat_id = posts.chat_id AND h.post_id = posts.post_id)`
const AGED_BY = `CASE WHEN ${IS_HIT} THEN fetched_at ELSE coalesce(posted_at, fetched_at) END`

/** Vectors of single posts, and of the profile that says what a chat is about. */
export type VectorTable = "post_vectors" | "chat_vectors"

/** Beside the message store and never inside it: the owner's messages and strangers' posts stay in separate files. */
export const discoveryPath = (env: NodeJS.ProcessEnv): string => join(dirname(storePath(env)), "discovery.db")

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY,
    telegram_id TEXT UNIQUE,
    username TEXT UNIQUE,
    invite TEXT UNIQUE,
    kind TEXT NOT NULL DEFAULT 'unknown',
    title TEXT,
    description TEXT,
    members INTEGER,
    language TEXT,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    card_fetched_at TEXT,
    status TEXT NOT NULL DEFAULT 'candidate'
  );
  CREATE TABLE IF NOT EXISTS observations (
    chat_id INTEGER NOT NULL REFERENCES chats(id),
    account TEXT NOT NULL,
    source TEXT NOT NULL,
    query TEXT NOT NULL DEFAULT '',
    seen_at TEXT NOT NULL,
    mentions INTEGER,
    chats INTEGER,
    last_mentioned_at TEXT,
    topic_hits INTEGER,
    via TEXT,
    PRIMARY KEY (chat_id, account, source, query)
  );
  CREATE TABLE IF NOT EXISTS edges (
    from_chat INTEGER NOT NULL REFERENCES chats(id),
    to_chat INTEGER NOT NULL REFERENCES chats(id),
    kind TEXT NOT NULL,
    account TEXT NOT NULL,
    seen INTEGER NOT NULL DEFAULT 1,
    last_seen TEXT NOT NULL,
    PRIMARY KEY (from_chat, to_chat, kind, account)
  );
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id),
    post_id INTEGER NOT NULL,
    posted_at TEXT,
    text TEXT NOT NULL,
    views INTEGER,
    source TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    UNIQUE (chat_id, post_id)
  );
  CREATE TABLE IF NOT EXISTS post_hits (
    chat_id INTEGER NOT NULL REFERENCES chats(id),
    post_id INTEGER NOT NULL,
    query TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, post_id, query)
  );
  CREATE TABLE IF NOT EXISTS post_vectors (
    model TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    vector BLOB NOT NULL,
    PRIMARY KEY (model, text_hash)
  );
  CREATE TABLE IF NOT EXISTS chat_vectors (
    model TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    vector BLOB NOT NULL,
    PRIMARY KEY (model, text_hash)
  );
  CREATE TABLE IF NOT EXISTS calls (
    account TEXT NOT NULL,
    day TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (account, day)
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS chats_fts USING fts5(
    title, description, content='chats', content_rowid='id', tokenize='trigram'
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(text, content='posts', content_rowid='id', tokenize='trigram');
  CREATE TRIGGER IF NOT EXISTS chats_ai AFTER INSERT ON chats BEGIN
    INSERT INTO chats_fts(rowid, title, description) VALUES (new.id, new.title, new.description);
  END;
  CREATE TRIGGER IF NOT EXISTS chats_au AFTER UPDATE OF title, description ON chats BEGIN
    INSERT INTO chats_fts(chats_fts, rowid, title, description) VALUES ('delete', old.id, old.title, old.description);
    INSERT INTO chats_fts(rowid, title, description) VALUES (new.id, new.title, new.description);
  END;
  CREATE TRIGGER IF NOT EXISTS chats_ad AFTER DELETE ON chats BEGIN
    INSERT INTO chats_fts(chats_fts, rowid, title, description) VALUES ('delete', old.id, old.title, old.description);
  END;
  CREATE TRIGGER IF NOT EXISTS posts_ai AFTER INSERT ON posts BEGIN
    INSERT INTO posts_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS posts_ad AFTER DELETE ON posts BEGIN
    INSERT INTO posts_fts(posts_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;
  CREATE TRIGGER IF NOT EXISTS posts_au AFTER UPDATE OF text ON posts BEGIN
    INSERT INTO posts_fts(posts_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO posts_fts(rowid, text) VALUES (new.id, new.text);
  END;
`

const CYRILLIC = /\p{Script=Cyrillic}/gu
const LATIN = /\p{Script=Latin}/gu

/** The script most of the text is written in: a hint for the reader, not a language detector. */
export const scriptOf = (text: string): string | null => {
  const cyrillic = text.match(CYRILLIC)?.length ?? 0
  const latin = text.match(LATIN)?.length ?? 0
  if (cyrillic + latin < 8) return null
  return cyrillic >= latin ? "cyrillic" : "latin"
}

const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))
const number = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value))

export const chatOf = (row: Record<string, unknown>): StoredChat => ({
  id: Number(row.id),
  telegramId: text(row.telegram_id),
  username: text(row.username),
  invite: text(row.invite),
  kind: String(row.kind) as ChatKind,
  title: text(row.title),
  description: text(row.description),
  pinned: text(row.pinned),
  members: number(row.members),
  language: text(row.language),
  firstSeen: String(row.first_seen),
  lastSeen: String(row.last_seen),
  cardFetchedAt: text(row.card_fetched_at),
  status: String(row.status) as StoredChat["status"],
})

export class DiscoveryDb {
  private constructor(
    readonly database: CacheDatabase,
    private readonly now: () => Date,
  ) {}

  static async open(path: string, now: () => Date = () => new Date()): Promise<DiscoveryDb> {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const database = await openCache(path)
    try {
      database.exec(SCHEMA)
      // A discovery.db made by 0.149 has no `via`; CREATE TABLE IF NOT EXISTS leaves its table as it was.
      const columns = database.prepare("PRAGMA table_info(observations)").all()
      if (!columns.some((column) => column.name === "via"))
        database.exec("ALTER TABLE observations ADD COLUMN via TEXT")
      if (
        !database
          .prepare("PRAGMA table_info(chats)")
          .all()
          .some((column) => column.name === "pinned")
      )
        database.exec("ALTER TABLE chats ADD COLUMN pinned TEXT")
      // A chat never previewed again would keep its posts for ever; a post without a date ages by when it was read,
      // and so does one Telegram's post search returned: that search reaches years back.
      const oldest = new Date(now().getTime() - POSTS_KEPT_DAYS * 86_400_000).toISOString()
      database.prepare(`DELETE FROM posts WHERE ${AGED_BY} < ?`).run(oldest)
      database.exec(
        `DELETE FROM post_hits WHERE NOT EXISTS
           (SELECT 1 FROM posts p WHERE p.chat_id = post_hits.chat_id AND p.post_id = post_hits.post_id)`,
      )
    } catch (error) {
      database.close()
      throw error
    }
    return new DiscoveryDb(database, now)
  }

  close(): void {
    this.database.close()
  }

  #stamp(): string {
    return this.now().toISOString()
  }

  #matches(facts: ChatFacts): StoredChat[] {
    const keys: [string, string | undefined][] = [
      ["telegram_id", facts.telegramId],
      ["username", facts.username],
      ["invite", facts.invite],
    ]
    const found = new Map<number, StoredChat>()
    for (const [column, value] of keys) {
      if (value === undefined) continue
      const row = this.database.prepare(`SELECT * FROM chats WHERE ${column} = ?`).get(value)
      if (row) found.set(Number(row.id), chatOf(row))
    }
    return [...found.values()].sort((a, b) => a.id - b.id)
  }

  #find(facts: ChatFacts): StoredChat | undefined {
    const [first, ...others] = this.#matches(facts)
    if (!first || others.length === 0) return first
    this.database.exec("SAVEPOINT merge_chats")
    try {
      let kept = first
      for (const other of others) {
        this.#merge(kept, other)
        kept = this.chat(first.id) as StoredChat
      }
      this.database.exec("RELEASE merge_chats")
      return kept
    } catch (error) {
      this.database.exec("ROLLBACK TO merge_chats")
      this.database.exec("RELEASE merge_chats")
      throw error
    }
  }

  /**
   * A forward names a channel by id, a link by username: once one source knows both, the two rows are one chat. The
   * older row keeps everything; what the younger knew fills its gaps.
   */
  #merge(kept: StoredChat, gone: StoredChat): void {
    const run = (sql: string, ...values: SqlValue[]) => this.database.prepare(sql).run(...values)
    for (const table of ["observations", "posts", "post_hits"])
      run(`UPDATE OR IGNORE ${table} SET chat_id = ? WHERE chat_id = ?`, kept.id, gone.id)
    run("DELETE FROM posts WHERE chat_id = ?", gone.id)
    run("DELETE FROM post_hits WHERE chat_id = ?", gone.id)
    run("DELETE FROM observations WHERE chat_id = ?", gone.id)
    run("UPDATE OR IGNORE edges SET from_chat = ? WHERE from_chat = ?", kept.id, gone.id)
    run("UPDATE OR IGNORE edges SET to_chat = ? WHERE to_chat = ?", kept.id, gone.id)
    run("DELETE FROM edges WHERE from_chat = ? OR to_chat = ? OR from_chat = to_chat", gone.id, gone.id)
    run("DELETE FROM chats WHERE id = ?", gone.id)
    const fill: [string, SqlValue | null, unknown][] = [
      ["telegram_id", gone.telegramId, kept.telegramId],
      ["username", gone.username, kept.username],
      ["invite", gone.invite, kept.invite],
      ["title", gone.title, kept.title],
      ["description", gone.description, kept.description],
      ["pinned", gone.pinned, kept.pinned],
      ["members", gone.members, kept.members],
      ["card_fetched_at", gone.cardFetchedAt, kept.cardFetchedAt],
    ]
    for (const [column, value, current] of fill)
      if (value !== null && (current === null || current === undefined))
        run(`UPDATE chats SET ${column} = ? WHERE id = ?`, value, kept.id)
    if (kept.kind === "unknown" && gone.kind !== "unknown")
      run("UPDATE chats SET kind = ? WHERE id = ?", gone.kind, kept.id)
    if (STATUS_WEIGHT[gone.status] > STATUS_WEIGHT[kept.status])
      run("UPDATE chats SET status = ? WHERE id = ?", gone.status, kept.id)
  }

  chat(id: number): StoredChat | undefined {
    const row = this.database.prepare("SELECT * FROM chats WHERE id = ?").get(id)
    return row ? chatOf(row) : undefined
  }

  chatByUsername(username: string): StoredChat | undefined {
    return this.#find({ username })
  }

  /** One row per chat, whichever of its id, username or invite a source knew; known facts are kept unless replaced. */
  saveChat(facts: ChatFacts): StoredChat {
    const now = this.#stamp()
    const found = this.#find(facts)
    const status = facts.joined === true ? "joined" : undefined
    const language = scriptOf(`${facts.title ?? ""} ${facts.description ?? ""}`)
    if (!found) {
      const row = this.database
        .prepare(
          `INSERT INTO chats (telegram_id, username, invite, kind, title, description, pinned, members, language,
             first_seen, last_seen, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          facts.telegramId ?? null,
          facts.username ?? null,
          facts.invite ?? null,
          facts.kind ?? "unknown",
          facts.title ?? null,
          facts.description ?? null,
          facts.pinned ?? null,
          facts.members ?? null,
          language,
          now,
          now,
          status ?? "candidate",
        )
      return chatOf(row as Record<string, unknown>)
    }
    const changes: [string, SqlValue][] = [["last_seen", now]]
    const set = (column: string, value: SqlValue | undefined, current: unknown) => {
      if (value !== undefined && value !== current) changes.push([column, value])
    }
    // #find merged every row these keys name, so a key the row lacks is no other row's either.
    if (facts.telegramId !== undefined && found.telegramId === null) changes.push(["telegram_id", facts.telegramId])
    if (facts.username !== undefined && found.username === null) changes.push(["username", facts.username])
    if (facts.invite !== undefined && found.invite === null) changes.push(["invite", facts.invite])
    if (facts.kind !== undefined && facts.kind !== "unknown") set("kind", facts.kind, found.kind)
    set("title", facts.title, found.title)
    set("description", facts.description, found.description)
    set("pinned", facts.pinned, found.pinned)
    set("members", facts.members, found.members)
    if (language) set("language", language, found.language)
    if (status) set("status", status, found.status)
    // Telegram itself naming the chat outweighs a preview page that showed nothing. Only Telegram saying the account
    // left ends an old `joined`: a chat missing from the store, or a `min` copy of it, says nothing.
    else if (
      facts.telegramId !== undefined &&
      (found.status === "missing" || found.status === "person" || (found.status === "joined" && facts.left === true))
    )
      set("status", "candidate", found.status)
    const row = this.database
      .prepare(`UPDATE chats SET ${changes.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ? RETURNING *`)
      .get(...changes.map(([, value]) => value), found.id)
    return chatOf(row as Record<string, unknown>)
  }

  markStatus(chatId: number, status: StoredChat["status"]): void {
    this.database.prepare("UPDATE chats SET status = ? WHERE id = ?").run(status, chatId)
  }

  markCardFetched(chatId: number): void {
    this.database.prepare("UPDATE chats SET card_fetched_at = ? WHERE id = ?").run(this.#stamp(), chatId)
  }

  observe(chatId: number, account: string, observation: Observation): void {
    this.database
      .prepare(
        `INSERT INTO observations (chat_id, account, source, query, seen_at, mentions, chats, last_mentioned_at,
           topic_hits, via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (chat_id, account, source, query) DO UPDATE SET
           seen_at = excluded.seen_at,
           mentions = coalesce(excluded.mentions, mentions),
           chats = coalesce(excluded.chats, chats),
           last_mentioned_at = coalesce(excluded.last_mentioned_at, last_mentioned_at),
           topic_hits = coalesce(excluded.topic_hits, topic_hits),
           via = coalesce(excluded.via, via)`,
      )
      .run(
        chatId,
        account,
        observation.source,
        observation.query ?? "",
        this.#stamp(),
        observation.mentions ?? null,
        observation.chats ?? null,
        observation.lastMentionedAt ?? null,
        observation.topicHits ?? null,
        observation.via ?? null,
      )
  }

  /** Own-chat mentions are counted afresh on every scan, for the topic of that scan alone. */
  forgetOwnMentions(account: string, query: string): void {
    this.database
      .prepare("DELETE FROM observations WHERE account = ? AND source = 'own_chats' AND query = ?")
      .run(account, query)
  }

  connect(from: number, to: number, kind: EdgeKind, account: string): void {
    if (from === to) return
    this.database
      .prepare(
        `INSERT INTO edges (from_chat, to_chat, kind, account, last_seen) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (from_chat, to_chat, kind, account) DO UPDATE SET seen = seen + 1, last_seen = excluded.last_seen`,
      )
      .run(from, to, kind, account, this.#stamp())
  }

  /** Keeps the newest posts of a chat within the limits above; a post seen again keeps one row. */
  /**
   * Keeps the newest posts of a chat within the limits above; a post seen again keeps one row. With `query`, the
   * posts are what Telegram's post search returned for it: they are kept apart from the per-chat limit, so a channel
   * whose preview filled it still shows them.
   */
  savePosts(chatId: number, posts: Omit<StoredPost, "chatId">[], source: Source, query?: string): void {
    const now = this.#stamp()
    const insert = this.database.prepare(
      `INSERT INTO posts (chat_id, post_id, posted_at, text, views, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (chat_id, post_id) DO UPDATE SET text = excluded.text, views = excluded.views,
         fetched_at = excluded.fetched_at`,
    )
    const hit = this.database.prepare(
      `INSERT INTO post_hits (chat_id, post_id, query, seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (chat_id, post_id, query) DO UPDATE SET seen_at = excluded.seen_at`,
    )
    for (const post of posts) {
      insert.run(chatId, post.postId, post.postedAt, post.text, post.views, source, now)
      if (query !== undefined) hit.run(chatId, post.postId, query, now)
    }
    const oldest = new Date(this.now().getTime() - POSTS_KEPT_DAYS * 86_400_000).toISOString()
    this.database
      .prepare(
        `DELETE FROM posts WHERE chat_id = ? AND (
           ${AGED_BY} < ?
           OR (NOT ${IS_HIT}
             AND id NOT IN (SELECT id FROM posts p WHERE p.chat_id = ? AND NOT EXISTS
               (SELECT 1 FROM post_hits h WHERE h.chat_id = p.chat_id AND h.post_id = p.post_id)
               ORDER BY post_id DESC LIMIT ?)))`,
      )
      .run(chatId, oldest, chatId, POSTS_PER_CHAT)
    this.database
      .prepare(
        `DELETE FROM post_hits WHERE chat_id = ? AND NOT EXISTS
           (SELECT 1 FROM posts p WHERE p.chat_id = post_hits.chat_id AND p.post_id = post_hits.post_id)`,
      )
      .run(chatId)
  }

  /** Posts Telegram's post search returned for any of these queries, by row id, with the queries for each. */
  postHits(queries: readonly string[]): Map<number, string[]> {
    const found = new Map<number, string[]>()
    if (queries.length === 0) return found
    const rows = this.database
      .prepare(
        `SELECT p.id, h.query FROM post_hits h JOIN posts p ON p.chat_id = h.chat_id AND p.post_id = h.post_id
         WHERE h.query IN (${queries.map(() => "?").join(", ")})`,
      )
      .all(...queries)
    for (const row of rows) {
      const id = Number(row.id)
      found.set(id, [...(found.get(id) ?? []), String(row.query)])
    }
    return found
  }

  /** The kept vectors of one model, by the hash of the text they were made from. */
  vectors(model: string, table: VectorTable = "post_vectors"): Map<string, Float32Array> {
    const found = new Map<string, Float32Array>()
    for (const row of this.database.prepare(`SELECT text_hash, vector FROM ${table} WHERE model = ?`).all(model)) {
      const bytes = row.vector as Uint8Array
      // A copy, aligned: the driver's buffer may start at any byte.
      found.set(String(row.text_hash), new Float32Array(new Uint8Array(bytes).buffer))
    }
    return found
  }

  saveVectors(model: string, vectors: ReadonlyMap<string, Float32Array>, table: VectorTable = "post_vectors"): void {
    const insert = this.database.prepare(`INSERT OR REPLACE INTO ${table} (model, text_hash, vector) VALUES (?, ?, ?)`)
    this.database.exec("SAVEPOINT save_vectors")
    try {
      for (const [hash, vector] of vectors)
        insert.run(model, hash, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength))
      this.database.exec("RELEASE save_vectors")
    } catch (error) {
      this.database.exec("ROLLBACK TO save_vectors")
      this.database.exec("RELEASE save_vectors")
      throw error
    }
  }

  /**
   * Vectors of texts nothing kept has any more: posts age out, an edited post's text changes, and a chat's profile
   * changes with its posts. Each table is kept by its own texts only.
   */
  forgetVectors(keep: ReadonlySet<string>, table: VectorTable = "post_vectors"): number {
    const gone = this.database
      .prepare(`SELECT DISTINCT text_hash FROM ${table}`)
      .all()
      .map((row) => String(row.text_hash))
      .filter((hash) => !keep.has(hash))
    if (gone.length === 0) return 0
    this.database
      .prepare(`DELETE FROM ${table} WHERE text_hash IN (SELECT value FROM json_each(?))`)
      .run(JSON.stringify(gone))
    return gone.length
  }

  /** Every row of this account, in any table that has them; the public chats and posts it found name no account. */
  forgetAccount(account: string): void {
    const tables = this.database
      .prepare(
        `SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
         WHERE m.type = 'table' AND c.name = 'account'`,
      )
      .all()
    for (const { name } of tables) this.database.prepare(`DELETE FROM "${String(name)}" WHERE account = ?`).run(account)
  }

  /** Calls this account made today (UTC), and one more counted when `add` is set. */
  callsToday(account: string, add = 0): number {
    const day = this.#stamp().slice(0, 10)
    if (add > 0)
      this.database
        .prepare(
          `INSERT INTO calls (account, day, count) VALUES (?, ?, ?)
           ON CONFLICT (account, day) DO UPDATE SET count = count + excluded.count`,
        )
        .run(account, day, add)
    const row = this.database.prepare("SELECT count FROM calls WHERE account = ? AND day = ?").get(account, day)
    return row ? Number(row.count) : 0
  }
}
