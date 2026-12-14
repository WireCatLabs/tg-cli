import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { DiscoveryDb, POSTS_PER_CHAT } from "./db.js"
import { rankChats } from "./rank.js"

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
      const one = db.saveChat({ telegramId: "-1007770001", username: "synthetic_digest", members: 40 })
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
