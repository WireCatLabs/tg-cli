import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openCache } from "@wirecat/cli-core"
import { describe, expect, it } from "vitest"
import { DiscoveryDb, POSTS_PER_CHAT } from "./db.js"
import { rankChats, rankPosts } from "./rank.js"

const open = () => DiscoveryDb.open(join(mkdtempSync(join(tmpdir(), "tg-discovery-db-")), "discovery.db"))

describe("discovery.db", () => {
  it("makes one chat of a forward's id and a link's username once a source knows both", async () => {
    const db = await open()
    try {
      const byId = db.saveChat({ telegramId: "-1007770001", kind: "channel", title: "Synthetic digest" })
      const byName = db.saveChat({ username: "synthetic_digest" })
      db.observe(byId.id, "1", { source: "own_chats", query: "digest", mentions: 2, chats: 1, topicHits: 1 })
      db.observe(byName.id, "1", { source: "web_preview" })
      db.savePosts(
        byName.id,
        [{ postId: 1, postedAt: new Date().toISOString(), text: "digest of the week", views: 3 }],
        "web_preview",
      )
      db.savePosts(
        byName.id,
        [{ postId: 2, postedAt: "2022-01-01T00:00:00.000Z", text: "week roundup", views: 1 }],
        "search_posts",
        "digest",
      )
      const one = db.saveChat({ telegramId: "-1007770001", username: "synthetic_digest", members: 40 })
      expect(rankPosts(db, ["digest"], new Date()).map((ranked) => [ranked.chat.id, ranked.post.postId])).toEqual([
        [byId.id, 1],
        [byId.id, 2],
      ])
      expect(one).toMatchObject({ id: byId.id, username: "synthetic_digest", title: "Synthetic digest", members: 40 })
      expect(db.chat(byName.id)).toBeUndefined()
      const [ranked] = rankChats(db, "1", ["digest"])
      expect(ranked?.chat.id).toBe(byId.id)
      expect(ranked?.sources).toEqual(["own_chats", "web_preview"])
    } finally {
      db.close()
    }
  })

  it("keeps at most the newest posts a chat, and none past the window", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "busy_feed", kind: "channel" })
      const now = Date.now()
      const posts = Array.from({ length: POSTS_PER_CHAT + 5 }, (_, index) => ({
        postId: index + 1,
        postedAt: new Date(now - (POSTS_PER_CHAT + 5 - index) * 3_600_000).toISOString(),
        text: `post ${index + 1}`,
        views: null,
      }))
      db.savePosts(
        chat.id,
        [{ postId: 0, postedAt: "2020-01-01T00:00:00.000Z", text: "old", views: null }, ...posts],
        "web_preview",
      )
      const ids = db.database
        .prepare("SELECT post_id FROM posts ORDER BY post_id")
        .all()
        .map((row) => Number(row.post_id))
      expect(ids).toHaveLength(POSTS_PER_CHAT)
      expect(ids[0]).toBe(6)
    } finally {
      db.close()
    }
  })

  it("keeps a post Telegram's search returned past the per-chat limit and its date, and lists it by that search", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "full_feed_q", kind: "channel" })
      const at = new Date().toISOString()
      const fresh = Array.from({ length: POSTS_PER_CHAT }, (_, index) => ({
        postId: 1000 + index,
        postedAt: at,
        text: `news ${index}`,
        views: null,
      }))
      db.savePosts(chat.id, fresh, "web_preview")
      // Old, and with none of the query's words: Telegram matched it, so it is listed all the same.
      const old = { postId: 5, postedAt: "2021-03-01T00:00:00.000Z", text: "сделаю макет коробки", views: 9 }
      db.savePosts(chat.id, [old], "search_posts", "нужен дизайн упаковки")
      db.savePosts(chat.id, [{ postId: 2000, postedAt: at, text: "news again", views: null }], "web_preview")
      const ranked = rankPosts(db, ["нужен дизайн упаковки"], new Date())
      expect(ranked.map((one) => one.post.postId)).toEqual([5])
      expect(ranked[0]?.why).toEqual([`Telegram's post search returned it for "нужен дизайн упаковки"`])
      expect(ranked[0]?.matched).toEqual([])
      expect(rankPosts(db, ["other topic"], new Date())).toEqual([])
    } finally {
      db.close()
    }
  })

  it("finds kept posts by the stems of most of the topic's words, in any order, and says which matched", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "talk_q", kind: "channel" })
      const at = new Date().toISOString()
      db.savePosts(
        chat.id,
        [
          { postId: 1, postedAt: at, text: "Есть ли поиск сразу по всем моим чатам в Телеграме?", views: null },
          { postId: 2, postedAt: at, text: "Телеграм выкатил новые чаты", views: null },
          { postId: 3, postedAt: at, text: "Нужна дизайнер упаковки для чая", views: null },
          { postId: 4, postedAt: at, text: "дизайн сайта", views: null },
        ],
        "web_preview",
      )
      const all = rankPosts(db, ["поиск по всем чатам телеграм"], new Date())
      expect(all.map((one) => one.post.postId)).toEqual([1])
      expect(all[0]?.why).toEqual([
        `has "поиск", "всем", "чатам", "телеграм": 4 of 4 words of "поиск по всем чатам телеграм"`,
      ])
      const packaging = rankPosts(db, ["нужен дизайн упаковки"], new Date())
      expect(packaging.map((one) => one.post.postId)).toEqual([3])
      expect(packaging[0]?.matched).toEqual(["нужен", "дизайн", "упаковки"])
    } finally {
      db.close()
    }
  })

  it("merges three rows into one, keeping what each knew and the surest status", async () => {
    const db = await open()
    try {
      const byId = db.saveChat({ telegramId: "-1007770002", kind: "channel" })
      const byName = db.saveChat({ username: "three_way", title: "Three way" })
      db.markStatus(byName.id, "missing")
      const byInvite = db.saveChat({ invite: "Invite123456", description: "about it", members: 12 })
      const one = db.saveChat({ telegramId: "-1007770002", username: "three_way", invite: "Invite123456" })
      expect(one).toMatchObject({
        id: byId.id,
        title: "Three way",
        description: "about it",
        members: 12,
        status: "candidate",
      })
      expect(db.chat(byInvite.id)).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it("drops posts past the window when it opens, dated or not", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-discovery-db-")), "discovery.db")
    const then = new Date("2026-01-01T00:00:00.000Z")
    const old = await DiscoveryDb.open(path, () => then)
    const chat = old.saveChat({ username: "quiet_feed" })
    old.savePosts(chat.id, [{ postId: 1, postedAt: null, text: "undated", views: null }], "web_preview")
    old.close()
    const db = await DiscoveryDb.open(path, () => new Date("2026-06-01T00:00:00.000Z"))
    try {
      expect(db.database.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(0)
    } finally {
      db.close()
    }
  })

  it("keeps a bare @name that may be a person below every known chat, however often it was named", async () => {
    const db = await open()
    try {
      const person = db.saveChat({ username: "flat_agent_q" })
      db.observe(person.id, "1", {
        source: "own_chats",
        query: "designer",
        mentions: 400,
        chats: 6,
        topicHits: 193,
        via: "mention",
      })
      const group = db.saveChat({ telegramId: "-1007770010", username: "pixel_people", kind: "group", title: "Pixels" })
      db.observe(group.id, "1", { source: "contacts_search", query: "designer" })
      const linked = db.saveChat({ username: "studio_link_q" })
      db.observe(linked.id, "1", { source: "own_chats", query: "designer", chats: 2, topicHits: 3, via: "link" })
      const ranked = rankChats(db, "1", ["designer"])
      expect(ranked.map((one) => one.chat.username)).toEqual(["pixel_people", "studio_link_q", "flat_agent_q"])
      expect(ranked.at(-1)).toMatchObject({ maybePerson: true })
      expect(ranked.at(-1)?.why.join("; ")).toMatch(/@-mentioned in 6 of your chats.*often a person or a bot/)
      expect(ranked[0]?.maybePerson).toBe(false)
    } finally {
      db.close()
    }
  })

  it("lists a channel only the owner's chats name, with nothing on the topic, after every topical chat", async () => {
    const db = await open()
    try {
      const rentals = db.saveChat({
        telegramId: "-1007770030",
        username: "flats_synth_q",
        kind: "channel",
        title: "Flats for rent",
        description: "Rooms and flats, daily",
        members: 90_000,
      })
      db.observe(rentals.id, "1", { source: "own_chats", query: "designer", chats: 6, topicHits: 5, via: "link" })
      db.observe(rentals.id, "1", { source: "web_preview" })
      db.savePosts(
        rentals.id,
        [{ postId: 1, postedAt: new Date().toISOString(), text: "two rooms near the beach", views: 10 }],
        "web_preview",
      )
      const studio = db.saveChat({
        telegramId: "-1007770031",
        username: "studio_q",
        kind: "group",
        title: "Studio",
        description: "for a designer or two",
      })
      db.observe(studio.id, "1", { source: "web_preview" })
      const ranked = rankChats(db, "1", ["designer"])
      expect(ranked.map((one) => one.chat.username)).toEqual(["studio_q", "flats_synth_q"])
      expect(ranked[1]?.score).toBeGreaterThan(ranked[0]?.score ?? 0)
      expect(ranked[1]).toMatchObject({ offTopic: true, maybePerson: false })
      expect(ranked[1]?.why.join("; ")).toMatch(/only your chats name it/)
      expect(ranked[0]?.offTopic).toBe(false)
    } finally {
      db.close()
    }
  })

  it("ranks a text copied many times below a post seen once", async () => {
    const db = await open()
    try {
      const at = new Date().toISOString()
      const ad = db.saveChat({ username: "ads_synth_q", kind: "channel" })
      const copy = (index: number) => ({ postId: index + 1, postedAt: at, text: "ux designer", views: 1 })
      db.savePosts(
        ad.id,
        Array.from({ length: 20 }, (_, index) => copy(index)),
        "web_preview",
      )
      const real = db.saveChat({ username: "real_synth_q", kind: "channel" })
      db.savePosts(real.id, [{ postId: 7, postedAt: null, text: "looking for a designer", views: 1 }], "web_preview")
      const ranked = rankPosts(db, ["designer", "ux"], new Date())
      expect(ranked.map((one) => one.chat.username)).toEqual(["real_synth_q", "ads_synth_q"])
      expect(ranked[1]?.copies).toBeGreaterThan(5)
    } finally {
      db.close()
    }
  })

  it("says where a name seen only on a preview page came from, and that the match was its username", async () => {
    const db = await open()
    try {
      const onTopic = db.saveChat({ username: "designer_hub_q" })
      db.observe(onTopic.id, "1", { source: "mentioned_on_preview", query: "some_page_q" })
      const other = db.saveChat({ username: "someone_q" })
      db.observe(other.id, "1", { source: "mentioned_on_preview", query: "some_page_q" })
      const page = db.saveChat({ username: "old_page_q", kind: "channel" })
      const fromOldRun = db.saveChat({ username: "designer_old_q" })
      db.connect(page.id, fromOldRun.id, "link", "1")
      const ranked = rankChats(db, "1", ["designer"])
      expect(ranked.map((one) => one.chat.username).slice(0, 2)).toEqual(["designer_hub_q", "designer_old_q"])
      expect(ranked[0]).toMatchObject({ sources: ["mentioned_on_preview"], maybePerson: false })
      expect(ranked[0]?.why).toEqual(['username has "designer"', "named on the t.me page of @some_page_q"])
      expect(ranked[1]).toMatchObject({ sources: ["mentioned_on_preview"] })
      expect(ranked[1]?.why).toContain("named on the t.me page of @old_page_q")
    } finally {
      db.close()
    }
  })

  it("ends an old `joined` only when Telegram says the account left", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ telegramId: "-1007770020", username: "left_one", joined: true })
      expect(chat.status).toBe("joined")
      expect(db.saveChat({ username: "left_one", joined: false }).status).toBe("joined")
      expect(db.saveChat({ telegramId: "-1007770020", joined: false }).status).toBe("joined")
      expect(db.saveChat({ telegramId: "-1007770020", joined: false, left: true }).status).toBe("candidate")
    } finally {
      db.close()
    }
  })

  it("reads `_` and `%` in a short word as letters", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "short_words", kind: "channel" })
      const at = new Date().toISOString()
      db.savePosts(
        chat.id,
        [
          { postId: 1, postedAt: at, text: "x_ marks it", views: null },
          { postId: 2, postedAt: at, text: "xy only", views: null },
        ],
        "web_preview",
      )
      expect(rankPosts(db, ["x_"], new Date()).map((one) => one.post.postId)).toEqual([1])
    } finally {
      db.close()
    }
  })

  it("adds the column a discovery.db from 0.149 lacks", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-discovery-db-")), "discovery.db")
    const old = await openCache(path)
    old.exec(`CREATE TABLE observations (
      chat_id INTEGER NOT NULL, account TEXT NOT NULL, source TEXT NOT NULL, query TEXT NOT NULL DEFAULT '',
      seen_at TEXT NOT NULL, mentions INTEGER, chats INTEGER, last_mentioned_at TEXT, topic_hits INTEGER,
      PRIMARY KEY (chat_id, account, source, query))`)
    old.close()
    const db = await DiscoveryDb.open(path)
    try {
      const chat = db.saveChat({ username: "old_file_q" })
      db.observe(chat.id, "1", { source: "own_chats", query: "q", via: "mention" })
      expect(db.database.prepare("SELECT via FROM observations").get()?.via).toBe("mention")
    } finally {
      db.close()
    }
  })

  it("adds the pinned column and the chat vectors a discovery.db from 0.149.8 lacks, and keeps its chats", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-discovery-db-")), "discovery.db")
    const old = await openCache(path)
    old.exec(`CREATE TABLE chats (
      id INTEGER PRIMARY KEY, telegram_id TEXT UNIQUE, username TEXT UNIQUE, invite TEXT UNIQUE,
      kind TEXT NOT NULL DEFAULT 'unknown', title TEXT, description TEXT, members INTEGER, language TEXT,
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, card_fetched_at TEXT, status TEXT NOT NULL DEFAULT 'candidate')`)
    old.exec(`INSERT INTO chats (telegram_id, username, kind, title, first_seen, last_seen)
      VALUES ('-1007770009', 'old_group_q', 'group', 'Old group', '2026-12-01', '2026-12-01')`)
    old.close()
    const db = await DiscoveryDb.open(path)
    try {
      expect(db.chatByUsername("old_group_q")).toMatchObject({ title: "Old group", pinned: null })
      db.saveChat({ telegramId: "-1007770009", pinned: "Без рекламы" })
      expect(db.chatByUsername("old_group_q")?.pinned).toBe("Без рекламы")
      db.saveChat({ telegramId: "-1007770009", pinned: null })
      expect(db.chatByUsername("old_group_q")?.pinned).toBeNull()
      db.saveVectors("fake:1", new Map([["hash", new Float32Array([1, 0])]]), "chat_vectors")
      expect(db.vectors("fake:1", "chat_vectors").get("hash")).toEqual(new Float32Array([1, 0]))
      expect(db.vectors("fake:1").size).toBe(0)
    } finally {
      db.close()
    }
  })

  it("counts calls per account and day", async () => {
    const db = await open()
    try {
      db.callsToday("1", 1)
      db.callsToday("1", 2)
      expect(db.callsToday("1")).toBe(3)
      expect(db.callsToday("2")).toBe(0)
    } finally {
      db.close()
    }
  })
})
