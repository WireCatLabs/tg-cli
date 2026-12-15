import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CliError } from "@wirecat/cli-base"
import { describe, expect, it } from "vitest"
import { DiscoveryDb } from "./db.js"
import { MEANING_FLOOR, nearness, type PostEmbedder } from "./meaning.js"
import { fusePosts, rankPosts } from "./rank.js"
import { discoverPosts } from "./run.js"

const open = () => DiscoveryDb.open(join(mkdtempSync(join(tmpdir(), "tg-discovery-meaning-")), "discovery.db"))

const unit = (values: number[]) => {
  const length = Math.hypot(...values)
  return new Float32Array(values.map((value) => value / length))
}

/**
 * A stand-in model with one idea: how often a text speaks of "переписк". Every query asks for it, so a post that
 * never says it is far (0.20), once is near (0.83), twice nearer (0.96).
 */
const fakeModel = () => {
  const passages: string[] = []
  const embedder: PostEmbedder = {
    key: "fake:1",
    embed: async (texts, kind) => {
      if (kind === "passage") passages.push(...texts)
      return texts.map((text) => (kind === "query" ? unit([1, 0.2]) : unit([text.split("переписк").length - 1, 1])))
    },
    close: async () => {},
  }
  return { passages, open: async () => embedder }
}

const quiet = () => {}

describe("ranking kept posts by meaning", () => {
  it("fuses the word ranking with the meaning ranking, and lists a near post the words missed", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "mcp_talk", kind: "channel" })
      const now = Date.now()
      const at = (hours: number) => new Date(now - hours * 3_600_000).toISOString()
      db.savePosts(
        chat.id,
        [
          { postId: 1, postedAt: at(1), text: "Вакансия: mcp telegram разработчик", views: null },
          {
            postId: 2,
            postedAt: at(2),
            text: "Свой mcp для telegram: читает переписку, вся переписка в LLM",
            views: null,
          },
          { postId: 3, postedAt: at(3), text: "Агент, который читает мою переписку", views: null },
          { postId: 4, postedAt: at(4), text: "Котики недели", views: null },
        ],
        "web_preview",
      )
      const words = rankPosts(db, ["mcp telegram"], new Date(now))
      expect(words.map((one) => one.post.postId)).toEqual([1, 2])
      const { passages, open: model } = fakeModel()
      const found = await discoverPosts(db, ["mcp telegram"], new Date(now), { open: model, note: quiet })
      expect(found.ranked.map((one) => one.post.postId)).toEqual([2, 1, 3])
      expect(passages).toHaveLength(4)
      const near = found.ranked.find((one) => one.post.postId === 3)
      expect(near).toMatchObject({ matched: [], copies: 1, why: ["near in meaning to the topic: 0.83"] })
      expect(near?.similarity).toBeGreaterThan(MEANING_FLOOR)
      expect(found.ranked[0]?.why.at(-1)).toBe("near in meaning to the topic: 0.96")
      expect(found.ranked[0]?.score).toBeGreaterThan(found.ranked[1]?.score ?? 1)
      const near2 = await nearness(db, ["mcp telegram"], model, quiet)
      const cosine = "cosine" in near2 ? near2.cosine : new Map<number, number>()
      const words2 = rankPosts(db, ["mcp telegram"], new Date(now))
      // Post 3 is the second nearest text: kept out when only the nearest one may join, and by a floor above it.
      expect(fusePosts(db, words2, cosine, { floor: 0, nearest: 1 }).map((one) => one.post.postId)).toEqual([2, 1])
      expect(fusePosts(db, words2, cosine, { floor: 0.9, nearest: 100 }).map((one) => one.post.postId)).toEqual([2, 1])
    } finally {
      db.close()
    }
  })

  it("ranks a text posted in many chats below a single post, though it is nearer", async () => {
    const db = await open()
    try {
      const at = new Date().toISOString()
      const ad = "Реклама: переписку, переписку, переписку в один клик"
      for (const name of ["ads_a", "ads_b", "ads_c", "ads_d"]) {
        const chat = db.saveChat({ username: name, kind: "channel" })
        db.savePosts(chat.id, [{ postId: 1, postedAt: at, text: ad, views: null }], "web_preview")
      }
      const own = db.saveChat({ username: "one_post", kind: "channel" })
      db.savePosts(
        own.id,
        [{ postId: 7, postedAt: at, text: "Хочу, чтобы ИИ знал мою переписку и переписку команды", views: null }],
        "web_preview",
      )
      const { passages, open: model } = fakeModel()
      const found = await discoverPosts(db, ["ассистент"], new Date(), { open: model, note: quiet })
      expect(found.ranked.map((one) => [one.chat.username, one.copies])).toEqual([
        ["one_post", 1],
        [expect.stringMatching(/^ads_/), 4],
      ])
      expect(found.ranked[1]?.copyChats).toBe(4)
      expect(passages).toHaveLength(2)
    } finally {
      db.close()
    }
  })

  it("leaves out chats the account is in, and embeds a text once until it changes", async () => {
    const db = await open()
    try {
      const at = new Date().toISOString()
      const chat = db.saveChat({ username: "talk_a", kind: "channel" })
      const joined = db.saveChat({ username: "talk_joined", kind: "channel" })
      db.savePosts(chat.id, [{ postId: 1, postedAt: at, text: "Читает переписку", views: null }], "web_preview")
      db.savePosts(joined.id, [{ postId: 1, postedAt: at, text: "Тоже про переписку", views: null }], "web_preview")
      db.markStatus(joined.id, "joined")
      const first = fakeModel()
      const notes: string[] = []
      const once = await nearness(db, ["ассистент"], first.open, (line) => notes.push(line))
      expect("cosine" in once && [...once.cosine.keys()]).toHaveLength(1)
      expect(first.passages).toEqual(["Читает переписку"])
      expect(notes).toEqual([
        "embedding 1 kept post with e5-small to rank them by meaning; later searches reuse the vectors",
      ])
      const again = fakeModel()
      expect(await nearness(db, ["ассистент"], again.open, quiet)).toMatchObject({ embedded: 0 })
      expect(again.passages).toEqual([])
      db.savePosts(chat.id, [{ postId: 1, postedAt: at, text: "Читает всю переписку", views: null }], "web_preview")
      const edited = fakeModel()
      await nearness(db, ["ассистент"], edited.open, quiet)
      expect(edited.passages).toEqual(["Читает всю переписку"])
      expect(db.database.prepare("SELECT count(*) AS n FROM post_vectors").get()).toEqual({ n: 1 })
    } finally {
      db.close()
    }
  })

  it("ranks by words alone, and says why, when the model cannot be opened", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "talk_b", kind: "channel" })
      const at = new Date().toISOString()
      db.savePosts(
        chat.id,
        [
          { postId: 1, postedAt: at, text: "mcp telegram", views: null },
          { postId: 2, postedAt: at, text: "Агент читает переписку", views: null },
        ],
        "web_preview",
      )
      const now = new Date()
      const found = await discoverPosts(db, ["mcp telegram"], now, {
        open: async () => {
          throw new CliError("configuration_error", "The explicit local embedding model is not installed")
        },
        note: quiet,
      })
      expect(found.ranked).toEqual(rankPosts(db, ["mcp telegram"], now))
      expect(found.meaning).toEqual({
        model: "e5-small",
        unavailable: "The explicit local embedding model is not installed",
        notInstalled: true,
      })

      let closed = 0
      const broken = await discoverPosts(db, ["mcp telegram"], now, {
        open: async () => ({
          key: "fake:1",
          embed: async () => {
            throw new Error("runtime crashed")
          },
          close: async () => {
            closed++
            throw new Error("close failed too")
          },
        }),
        note: quiet,
      })
      expect(broken.ranked).toEqual(rankPosts(db, ["mcp telegram"], now))
      expect(broken.meaning).toEqual({
        model: "e5-small",
        unavailable: "embedding failed: runtime crashed",
        notInstalled: false,
      })
      expect(closed).toBe(1)
      const stopped = discoverPosts(db, ["mcp telegram"], now, {
        open: async () => {
          throw new CliError("cancelled", "stopped by --timeout")
        },
        note: quiet,
      })
      await expect(stopped).rejects.toThrow("stopped by --timeout")
    } finally {
      db.close()
    }
  })
})
