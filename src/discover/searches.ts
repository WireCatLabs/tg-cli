import type { DiscoveryDb } from "./db.js"
import type { RankedPost } from "./rank.js"
import { textKey } from "./rank.js"

/** A topic the owner asks about again and again: `discover searches run` runs each one, `--new` reports each post once. */
export interface SavedSearch {
  name: string
  topic: string
  also: string[]
  createdAt: string
  /** When Telegram's post search last ran for it; `null` before the first time. */
  searchedAt: string | null
  /** When `run` last ranked it. */
  ranAt: string | null
}

// Beside discovery.db's own tables and per account, as `observations` are: one store serves many profiles.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS saved_searches (
    account TEXT NOT NULL,
    name TEXT NOT NULL,
    topic TEXT NOT NULL,
    also TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    searched_at TEXT,
    ran_at TEXT,
    PRIMARY KEY (account, name)
  );
  CREATE TABLE IF NOT EXISTS reported_posts (
    account TEXT NOT NULL,
    chat TEXT NOT NULL,
    post_id INTEGER NOT NULL,
    text_key TEXT NOT NULL,
    search TEXT NOT NULL,
    reported_at TEXT NOT NULL,
    PRIMARY KEY (account, chat, post_id)
  );
  CREATE INDEX IF NOT EXISTS reported_posts_text ON reported_posts (account, text_key);
`

/**
 * A reported post stays reported this long. A post is a lead for about a week, so only a `--since-time` reaching
 * further back than this can list a post a second time.
 */
export const REPORTED_KEPT_DAYS = 180

/** A text this short ("+", a lone link) is many people's post, not one reposted: only its own row counts. */
export const SAME_TEXT_MIN = 20

const searchOf = (row: Record<string, unknown>): SavedSearch => ({
  name: String(row.name),
  topic: String(row.topic),
  also: JSON.parse(String(row.also)) as string[],
  createdAt: String(row.created_at),
  searchedAt: row.searched_at === null ? null : String(row.searched_at),
  ranAt: row.ran_at === null ? null : String(row.ran_at),
})

/** The same chat by whichever key it has: a username survives a row merge, a numeric id stands in without one. */
export const chatKeyOf = (post: Pick<RankedPost, "chat">): string =>
  post.chat.username ? post.chat.username.toLowerCase() : `id:${post.chat.telegramId ?? post.chat.id}`

export class SavedSearches {
  private constructor(
    private readonly db: DiscoveryDb,
    private readonly account: string,
    private readonly now: () => Date,
  ) {}

  static open(db: DiscoveryDb, account: string, now: () => Date = () => new Date()): SavedSearches {
    db.database.exec(SCHEMA)
    const oldest = new Date(now().getTime() - REPORTED_KEPT_DAYS * 86_400_000).toISOString()
    db.database.prepare("DELETE FROM reported_posts WHERE account = ? AND reported_at < ?").run(account, oldest)
    return new SavedSearches(db, account, now)
  }

  get(name: string): SavedSearch | undefined {
    const row = this.db.database
      .prepare("SELECT * FROM saved_searches WHERE account = ? AND name = ?")
      .get(this.account, name)
    return row ? searchOf(row) : undefined
  }

  /** By name. */
  list(): SavedSearch[] {
    return this.db.database
      .prepare("SELECT * FROM saved_searches WHERE account = ? ORDER BY name")
      .all(this.account)
      .map(searchOf)
  }

  /** The order a run asks Telegram in: never searched first, then the longest ago, so a small quota rotates. */
  inSearchOrder(): SavedSearch[] {
    return this.db.database
      .prepare(
        `SELECT * FROM saved_searches WHERE account = ?
         ORDER BY searched_at IS NOT NULL, searched_at, name`,
      )
      .all(this.account)
      .map(searchOf)
  }

  /** A new one, or with `replace` the same name's topic and words replaced; when it was searched is kept. */
  save(name: string, topic: string, also: readonly string[], replace: boolean): SavedSearch | undefined {
    const now = this.now().toISOString()
    const row = this.db.database
      .prepare(
        `INSERT INTO saved_searches (account, name, topic, also, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (account, name) DO ${replace ? "UPDATE SET topic = excluded.topic, also = excluded.also" : "NOTHING"}
         RETURNING *`,
      )
      .get(this.account, name, topic, JSON.stringify(also), now)
    return row ? searchOf(row) : undefined
  }

  delete(name: string): boolean {
    const gone = this.db.database
      .prepare("DELETE FROM saved_searches WHERE account = ? AND name = ? RETURNING name")
      .get(this.account, name)
    return gone !== undefined
  }

  markSearched(name: string): void {
    this.db.database
      .prepare("UPDATE saved_searches SET searched_at = ? WHERE account = ? AND name = ?")
      .run(this.now().toISOString(), this.account, name)
  }

  markRan(name: string): void {
    this.db.database
      .prepare("UPDATE saved_searches SET ran_at = ? WHERE account = ? AND name = ?")
      .run(this.now().toISOString(), this.account, name)
  }

  /** Reported before, by any saved search: this post itself, or the same text posted elsewhere. */
  reported(post: RankedPost): boolean {
    const key = textKey(post.post.text)
    const row = this.db.database
      .prepare(
        `SELECT 1 FROM reported_posts WHERE account = ? AND ((chat = ? AND post_id = ?) OR (? AND text_key = ?)) LIMIT 1`,
      )
      .get(this.account, chatKeyOf(post), post.post.postId, key.length >= SAME_TEXT_MIN ? 1 : 0, key)
    return row !== undefined
  }

  /** All of one run's posts or none: a run that breaks midway must not leave half its list recorded. */
  report(posts: readonly { post: RankedPost; search: string }[]): void {
    const insert = this.db.database.prepare(
      `INSERT INTO reported_posts (account, chat, post_id, text_key, search, reported_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (account, chat, post_id) DO NOTHING`,
    )
    const now = this.now().toISOString()
    this.db.database.exec("SAVEPOINT report_posts")
    try {
      for (const { post, search } of posts)
        insert.run(this.account, chatKeyOf(post), post.post.postId, textKey(post.post.text), search, now)
      this.db.database.exec("RELEASE report_posts")
    } catch (error) {
      this.db.database.exec("ROLLBACK TO report_posts")
      this.db.database.exec("RELEASE report_posts")
      throw error
    }
  }
}
