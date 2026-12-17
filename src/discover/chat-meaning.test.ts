import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CliError } from "@wirecat/cli-base"
import { describe, expect, it } from "vitest"
import { chatProfiles, discoverChatsRanked } from "./chat-meaning.js"
import { DiscoveryDb } from "./db.js"
import { nearness, type PostEmbedder } from "./meaning.js"
import { rankChats } from "./rank.js"

const open = () => DiscoveryDb.open(join(mkdtempSync(join(tmpdir(), "tg-discovery-chats-")), "discovery.db"))

const unit = (values: number[]) => {
  const length = Math.hypot(...values)
  return new Float32Array(values.map((value) => value / length))
}

/** A stand-in model with one idea, automation: a profile that speaks of it is near (0.96), any other far (0). */
const fakeModel = () => {
  const passages: string[] = []
  const embedder: PostEmbedder = {
    key: "fake:1",
    embed: async (texts, kind) => {
      if (kind === "passage") passages.push(...texts)
      return texts.map((text) =>
        kind === "query" ? unit([1, 0]) : /автоматиз/i.test(text) ? unit([1, 0.3]) : unit([0, 1]),
      )
    },
    close: async () => {},
  }
  return { passages, open: async () => embedder }
}

const quiet = () => {}

describe("ranking chats by what they are about", () => {
  it("profiles a chat by its title, description and own newest posts, never by an ad pasted into many chats", async () => {
    const db = await open()
    try {
      const at = (day: number) => new Date(Date.now() - (20 - day) * 86_400_000).toISOString()
      const feed = db.saveChat({ username: "feed_a", kind: "channel", title: "Feed A", description: "About A" })
      const other = db.saveChat({ username: "feed_b", kind: "channel", title: "Feed B" })
      db.saveChat({ username: "only_a_name" })
      const ad = "Купи курс по рекламе, скидка 90%"
      db.savePosts(
        feed.id,
        [
          ...Array.from({ length: 7 }, (_, index) => ({
            postId: index + 1,
            postedAt: at(index + 1),
            text: `Пост номер ${index + 1}`,
            views: null,
          })),
          { postId: 8, postedAt: at(9), text: ad, views: null },
          { postId: 9, postedAt: at(8), text: "Пост номер 7", views: null },
        ],
        "web_preview",
      )
      db.savePosts(other.id, [{ postId: 1, postedAt: at(9), text: ad, views: null }], "web_preview")
      const profiles = new Map(chatProfiles(db).map((one) => [one.id, one.text]))
      expect([...profiles.keys()].sort()).toEqual([feed.id, other.id].sort())
      expect(profiles.get(feed.id)).toBe(
        ["Feed A", "About A", "Пост номер 7", "Пост номер 6", "Пост номер 5", "Пост номер 4", "Пост номер 3"].join(
          "\n",
        ),
      )
      expect(profiles.get(other.id)).toBe("Feed B")
    } finally {
      db.close()
    }
  })

  it("joins words and meaning, lists a near chat the words missed, and keeps the tiers", async () => {
    const db = await open()
    try {
      const words = db.saveChat({ username: "tg_bots", kind: "channel", title: "Телеграм боты", members: 10 })
      const near = db.saveChat({ username: "auto_tg", kind: "group", title: "Автоматизация в телеграм" })
      const far = db.saveChat({ username: "cats", kind: "channel", title: "Котики" })
      const person = db.saveChat({ username: "maybe_someone" })
      const linked = db.saveChat({ username: "auto_links", kind: "channel", title: "Автоматизация процессов" })
      for (const chat of [words, near, far]) db.observe(chat.id, "1", { source: "web_preview" })
      db.observe(person.id, "1", { source: "mentioned_on_preview", query: "tg_bots" })
      db.connect(words.id, person.id, "link", "1")
      // Named only in the owner's chats and missing the topic's words: off the topic by words, on it by meaning.
      db.observe(linked.id, "1", { source: "own_chats", query: "телеграм боты", mentions: 3, chats: 2, topicHits: 1 })
      const terms = ["телеграм боты"]
      const byWords = rankChats(db, "1", terms)
      expect(byWords.map((one) => one.chat.username)).toEqual(["tg_bots", "auto_links", "maybe_someone"])
      expect(byWords.find((one) => one.chat.username === "auto_links")?.offTopic).toBe(true)

      const model = fakeModel()
      const found = await discoverChatsRanked(db, "1", terms, { open: model.open, note: quiet })
      // tg_bots: first by words, third by meaning; auto_links: second by both; auto_tg: first by meaning only.
      expect(found.ranked.map((one) => one.chat.username)).toEqual([
        "tg_bots",
        "auto_links",
        "auto_tg",
        "maybe_someone",
      ])
      const auto = found.ranked.find((one) => one.chat.username === "auto_tg")
      expect(auto).toMatchObject({ offTopic: false, maybePerson: false, why: ["near in meaning to the topic: 0.96"] })
      const links = found.ranked[1]
      expect(links).toMatchObject({ offTopic: false, similarity: 0.9578 })
      expect(links?.why.at(-1)).toBe("near in meaning to the topic: 0.96")
      expect(found.ranked[0]).toMatchObject({ similarity: 0, score: 0.03227 })
      expect(found.ranked.at(-1)).toMatchObject({ maybePerson: true, similarity: null })
      expect(model.passages).toHaveLength(4)
    } finally {
      db.close()
    }
  })

  it("keeps chat vectors apart from post vectors, and embeds a profile again only when it changes", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "auto_tg", kind: "group", title: "Автоматизация в телеграм" })
      db.savePosts(chat.id, [{ postId: 1, postedAt: null, text: "Про n8n", views: null }], "web_preview")
      const first = fakeModel()
      await discoverChatsRanked(db, "1", ["n8n"], { open: first.open, note: quiet })
      expect(first.passages).toEqual(["Автоматизация в телеграм\nПро n8n"])
      // A posts search forgets only post vectors.
      await nearness(db, ["n8n"], fakeModel().open, quiet)
      const notes: string[] = []
      const again = fakeModel()
      await discoverChatsRanked(db, "1", ["n8n"], { open: again.open, note: (line) => notes.push(line) })
      expect(again.passages).toEqual([])
      expect(notes).toEqual([])
      db.saveChat({ username: "auto_tg", description: "Боты и сценарии" })
      const changed = fakeModel()
      await discoverChatsRanked(db, "1", ["n8n"], { open: changed.open, note: (line) => notes.push(line) })
      expect(changed.passages).toEqual(["Автоматизация в телеграм\nБоты и сценарии\nПро n8n"])
      expect(notes).toEqual([
        "embedding what 1 chat is about with e5-small to rank them by meaning; later searches reuse the vectors",
      ])
      expect(db.database.prepare("SELECT count(*) AS n FROM chat_vectors").get()).toEqual({ n: 1 })
      expect(db.database.prepare("SELECT count(*) AS n FROM post_vectors").get()).toEqual({ n: 1 })
    } finally {
      db.close()
    }
  })

  it("ranks by words alone, and says why, when the model cannot be opened", async () => {
    const db = await open()
    try {
      const chat = db.saveChat({ username: "tg_bots", kind: "channel", title: "Телеграм боты" })
      db.observe(chat.id, "1", { source: "web_preview" })
      const found = await discoverChatsRanked(db, "1", ["телеграм боты"], {
        open: async () => {
          throw new CliError("configuration_error", "The explicit local embedding model is not installed")
        },
        note: quiet,
      })
      expect(found.ranked).toEqual(rankChats(db, "1", ["телеграм боты"]))
      expect(found.meaning).toMatchObject({ model: "e5-small", notInstalled: true })
    } finally {
      db.close()
    }
  })
})
