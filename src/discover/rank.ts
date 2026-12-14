import { chatOf, type DiscoveryDb, type Source, type StoredChat, type StoredPost } from "./db.js"

export interface RankedChat {
  chat: StoredChat
  score: number
  why: string[]
  sources: Source[]
}

export interface RankedPost {
  chat: StoredChat
  post: StoredPost
  score: number
  matched: string[]
}

/** The topic and its synonyms, lower case, each once. */
export const termsOf = (topic: string, also: readonly string[] = []): string[] => [
  ...new Set([topic, ...also].map((term) => term.trim().toLowerCase()).filter((term) => term.length > 0)),
]

/** Own-chat counts are kept per topic: the same link is on topic for one search and not for the next. */
export const topicKey = (terms: readonly string[]): string => terms.join(", ")

/** A phrase query for the trigram index: any three letters inside a word match, as the message store's do. */
const phrase = (term: string) => `"${term.replaceAll('"', '""')}"`

const postHits = (db: DiscoveryDb, term: string): Map<number, number[]> => {
  const rows =
    term.length >= 3
      ? db.database
          .prepare(
            "SELECT p.id, p.chat_id FROM posts_fts JOIN posts p ON p.id = posts_fts.rowid WHERE posts_fts MATCH ?",
          )
          .all(phrase(term))
      : db.database.prepare("SELECT id, chat_id FROM posts WHERE lower(text) LIKE ?").all(`%${term}%`)
  const hits = new Map<number, number[]>()
  for (const row of rows) {
    const chat = Number(row.chat_id)
    hits.set(chat, [...(hits.get(chat) ?? []), Number(row.id)])
  }
  return hits
}

const EDGE_WEIGHT: Record<string, number> = { recommendation: 1, linked_chat: 1.5, forward: 0.5, link: 0.5 }
const EDGE_WORDS: Record<string, string> = {
  recommendation: "recommended next to",
  linked_chat: "discussion link with",
  forward: "forwarded by",
  link: "linked from",
}

const nameOf = (chat: StoredChat | undefined): string =>
  chat?.username ? `@${chat.username}` : (chat?.title ?? (chat?.telegramId ? `chat ${chat.telegramId}` : "a chat"))

/**
 * Local ranking, nothing asked of Telegram: the topic's words in the title, the description and the stored posts
 * first; then Telegram's own search, the owner's chats that name it, the chats it is linked with, and a little for size.
 */
export const rankChats = (db: DiscoveryDb, account: string, terms: readonly string[]): RankedChat[] => {
  const chats = db.database.prepare("SELECT * FROM chats").all().map(chatOf)
  const byId = new Map(chats.map((chat) => [chat.id, chat]))
  const scores = new Map<number, { score: number; why: string[]; text: number }>()
  const add = (chatId: number, points: number, why: string, text = 0) => {
    const entry = scores.get(chatId) ?? { score: 0, why: [], text: 0 }
    entry.score += points
    entry.text += text
    entry.why.push(why)
    scores.set(chatId, entry)
  }

  for (const chat of chats) {
    const title = chat.title?.toLowerCase() ?? ""
    const description = chat.description?.toLowerCase() ?? ""
    const inTitle = terms.filter((term) => title.includes(term) || chat.username?.includes(term))
    const inDescription = terms.filter((term) => !inTitle.includes(term) && description.includes(term))
    if (inTitle.length > 0) add(chat.id, 3 * inTitle.length, `title has ${inTitle.map((t) => `"${t}"`).join(", ")}`, 1)
    if (inDescription.length > 0)
      add(chat.id, 2 * inDescription.length, `description has ${inDescription.map((t) => `"${t}"`).join(", ")}`, 1)
  }
  const posts = new Map<number, Set<number>>()
  for (const term of terms)
    for (const [chat, ids] of postHits(db, term)) posts.set(chat, new Set([...(posts.get(chat) ?? []), ...ids]))
  for (const [chat, ids] of posts)
    add(chat, Math.min(ids.size, 10) * 0.5, `${ids.size} stored post${ids.size === 1 ? "" : "s"} match`, 1)

  const sources = new Map<number, Set<Source>>()
  const observations = db.database.prepare("SELECT * FROM observations WHERE account = ?").all(account)
  const key = topicKey(terms)
  for (const row of observations) {
    const chat = Number(row.chat_id)
    const source = String(row.source) as Source
    sources.set(chat, new Set([...(sources.get(chat) ?? []), source]))
    const query = String(row.query)
    if (source === "contacts_search" && terms.includes(query)) add(chat, 2, `Telegram's search finds it for "${query}"`)
    if (source === "search_posts" && terms.includes(query))
      add(chat, 1, `a post matched "${query}" in Telegram's search`)
    if (source === "own_chats" && query === key) {
      const hits = Number(row.topic_hits ?? 0)
      const inChats = Number(row.chats ?? 0)
      const points = Math.min(hits * 1.5, 6) + Math.log2(1 + inChats) * 0.5
      if (hits > 0 || scores.has(chat))
        add(
          chat,
          points,
          `named in ${inChats} of your chats${hits > 0 ? `, ${hits} time${hits === 1 ? "" : "s"} next to the topic` : ""}`,
        )
    }
  }

  const relevant = new Set([...scores.entries()].filter(([, entry]) => entry.text > 0).map(([id]) => id))
  const edges = db.database.prepare("SELECT from_chat, to_chat, kind FROM edges WHERE account = ?").all(account)
  const graph = new Map<number, number>()
  for (const edge of edges) {
    const [from, to, kind] = [Number(edge.from_chat), Number(edge.to_chat), String(edge.kind)]
    for (const [near, seed] of [
      [to, from],
      [from, to],
    ] as const) {
      if (!relevant.has(seed) || relevant.has(near)) continue
      if ((graph.get(near) ?? 0) >= 3) continue
      const weight = EDGE_WEIGHT[kind] ?? 0.5
      graph.set(near, (graph.get(near) ?? 0) + weight)
      add(near, weight, `${EDGE_WORDS[kind] ?? "linked with"} ${nameOf(byId.get(seed))}`)
    }
  }

  const shown = (chat: StoredChat) => chat.status === "candidate"
  return [...scores.entries()]
    .flatMap(([id, entry]) => {
      const chat = byId.get(id)
      if (!chat || !shown(chat)) return []
      const size = chat.members ? Math.log10(1 + chat.members) * 0.3 : 0
      return [
        {
          chat,
          score: Math.round((entry.score + size) * 100) / 100,
          why: entry.why,
          sources: [...(sources.get(id) ?? [])].sort(),
        },
      ]
    })
    .sort((a, b) => b.score - a.score || (b.chat.members ?? 0) - (a.chat.members ?? 0) || a.chat.id - b.chat.id)
}

/** Stored posts that name the topic's words, the most words first, then the newest. */
export const rankPosts = (db: DiscoveryDb, terms: readonly string[], now: Date): RankedPost[] => {
  const matched = new Map<number, string[]>()
  for (const term of terms)
    for (const [, ids] of postHits(db, term)) for (const id of ids) matched.set(id, [...(matched.get(id) ?? []), term])
  const posts = db.database.prepare("SELECT * FROM posts WHERE id = ?")
  return [...matched.entries()]
    .flatMap(([id, words]) => {
      const row = posts.get(id)
      if (!row) return []
      const chat = db.chat(Number(row.chat_id))
      if (chat?.status !== "candidate") return []
      const post: StoredPost = {
        chatId: chat.id,
        postId: Number(row.post_id),
        postedAt: row.posted_at === null ? null : String(row.posted_at),
        text: String(row.text),
        views: row.views === null ? null : Number(row.views),
      }
      const ageDays = post.postedAt ? (now.getTime() - Date.parse(post.postedAt)) / 86_400_000 : 90
      const fresh = Math.max(0, 1 - ageDays / 90)
      return [{ chat, post, score: Math.round((words.length * 2 + fresh) * 100) / 100, matched: words }]
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.post.postedAt ?? "").localeCompare(a.post.postedAt ?? "") ||
        b.post.postId - a.post.postId,
    )
}
