import { chatOf, type DiscoveryDb, type Source, type StoredChat, type StoredPost } from "./db.js"

export interface RankedChat {
  chat: StoredChat
  score: number
  why: string[]
  sources: Source[]
  /** Only an `@name` stands for it so far, not known to be a chat: most such names are people or bots. */
  maybePerson: boolean
  /** Only the owner's chats name it, and nothing it says matches the topic: listed after every chat that does. */
  offTopic: boolean
}

export interface RankedPost {
  chat: StoredChat
  post: StoredPost
  score: number
  matched: string[]
  /** Posts with the same text, this one included, and the chats they were posted in. */
  copies: number
  copyChats: number
}

const COPY_PREFIX = 200

/** Two posts with this key are one text reposted: case, spacing and what follows the first lines do not count. */
export const textKey = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, COPY_PREFIX)

/** The topic and its synonyms, lower case, each once. */
export const termsOf = (topic: string, also: readonly string[] = []): string[] => [
  ...new Set([topic, ...also].map((term) => term.trim().toLowerCase()).filter((term) => term.length > 0)),
]

/** Own-chat counts are kept per topic: the same link is on topic for one search and not for the next. */
export const topicKey = (terms: readonly string[]): string => terms.join(", ")

/** A phrase query for the trigram index: any three letters inside a word match, as the message store's do. */
const phrase = (term: string) => `"${term.replaceAll('"', '""')}"`

/** Per chat, the matching posts' ids and their `textKey`s. */
const postHits = (db: DiscoveryDb, term: string): Map<number, Map<number, string>> => {
  const rows =
    term.length >= 3
      ? db.database
          .prepare(
            `SELECT p.id, p.chat_id, p.text FROM posts_fts JOIN posts p ON p.id = posts_fts.rowid
             WHERE posts_fts MATCH ?`,
          )
          .all(phrase(term))
      : db.database
          .prepare("SELECT id, chat_id, text FROM posts WHERE lower(text) LIKE ? ESCAPE '\\'")
          .all(`%${term.replace(/[\\%_]/g, "\\$&")}%`)
  const hits = new Map<number, Map<number, string>>()
  for (const row of rows) {
    const chat = Number(row.chat_id)
    const posts = hits.get(chat) ?? new Map<number, string>()
    posts.set(Number(row.id), textKey(String(row.text)))
    hits.set(chat, posts)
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

const PREVIEW_SOURCE: Record<string, Source> = { link: "mentioned_on_preview", forward: "forwarded_on_preview" }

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

  const namedOnTopic = new Set<number>()
  for (const chat of chats) {
    const title = chat.title?.toLowerCase() ?? ""
    const description = chat.description?.toLowerCase() ?? ""
    const inTitle = terms.filter((term) => title.includes(term))
    const inUsername = terms.filter((term) => !inTitle.includes(term) && chat.username?.includes(term))
    const inDescription = terms.filter(
      (term) => !inTitle.includes(term) && !inUsername.includes(term) && description.includes(term),
    )
    const quoted = (words: string[]) => words.map((word) => `"${word}"`).join(", ")
    if (inTitle.length > 0) add(chat.id, 3 * inTitle.length, `title has ${quoted(inTitle)}`, 1)
    if (inUsername.length > 0) {
      add(chat.id, 3 * inUsername.length, `username has ${quoted(inUsername)}`, 1)
      namedOnTopic.add(chat.id)
    }
    if (inDescription.length > 0) add(chat.id, 2 * inDescription.length, `description has ${quoted(inDescription)}`, 1)
  }
  // A text reposted many times counts once: a channel that repeats one ad is not a channel about the topic.
  const posts = new Map<number, Set<string>>()
  for (const term of terms)
    for (const [chat, found] of postHits(db, term))
      posts.set(chat, new Set([...(posts.get(chat) ?? []), ...found.values()]))
  for (const [chat, texts] of posts)
    add(chat, Math.min(texts.size, 10) * 0.5, `${texts.size} stored post${texts.size === 1 ? "" : "s"} match`, 1)

  const sources = new Map<number, Set<Source>>()
  const mentionedOnly = new Set<number>()
  const namedOn = new Map<number, Set<string>>()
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
    if (source === "mentioned_on_preview" || source === "forwarded_on_preview")
      namedOn.set(chat, new Set([...(namedOn.get(chat) ?? []), query]))
    if (source === "own_chats" && query === key) {
      const hits = Number(row.topic_hits ?? 0)
      const inChats = Number(row.chats ?? 0)
      const mention = row.via === "mention"
      if (mention) mentionedOnly.add(chat)
      // A bare `@name` is as often a realtor or a recruiter as a chat: next to the topic it still earns little.
      const points = mention
        ? Math.min(hits, 2) * 0.5 + Math.log2(1 + inChats) * 0.25
        : Math.min(hits * 1.5, 6) + Math.log2(1 + inChats) * 0.5
      const times = hits > 0 ? `, ${hits} time${hits === 1 ? "" : "s"} next to the topic` : ""
      if (hits > 0 || scores.has(chat))
        add(chat, points, `${mention ? "@-mentioned" : "named"} in ${inChats} of your chats${times}`)
    }
  }

  const relevant = new Set([...scores.entries()].filter(([, entry]) => entry.text > 0).map(([id]) => id))
  const edges = db.database.prepare("SELECT from_chat, to_chat, kind FROM edges WHERE account = ?").all(account)
  const graph = new Map<number, number>()
  for (const edge of edges) {
    const [from, to, kind] = [Number(edge.from_chat), Number(edge.to_chat), String(edge.kind)]
    // Previews made by 0.149 left only these edges; they say the same as the observations made since.
    const [named, page] = kind === "link" ? [to, byId.get(from)] : kind === "forward" ? [from, byId.get(to)] : []
    if (named !== undefined && page?.username) {
      sources.set(named, new Set([...(sources.get(named) ?? []), PREVIEW_SOURCE[kind] as Source]))
      namedOn.set(named, new Set([...(namedOn.get(named) ?? []), page.username]))
    }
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

  // Most `@names` seen on preview pages or in the owner's chats turned out to be people or bots (owner's run,
  // 2026-12-14): one stays below every known chat until a preview or Telegram says what it is.
  const maybePerson = (chat: StoredChat) =>
    chat.kind === "unknown" &&
    chat.title === null &&
    chat.telegramId === null &&
    !namedOnTopic.has(chat.id) &&
    [...(sources.get(chat.id) ?? [])].every(
      (source) => source === "mentioned_on_preview" || (source === "own_chats" && mentionedOnly.has(chat.id)),
    )
  // Channels the owner's chats forward or link for other reasons (rentals for a "designer" search) ranked among
  // topical ones on link counts alone (owner's run, 2026-12-14). A preview only fills facts in, so it does not count.
  const offTopic = (id: number, text: number) => {
    const found = [...(sources.get(id) ?? [])]
    return (
      text === 0 && found.includes("own_chats") && found.every((one) => one === "own_chats" || one === "web_preview")
    )
  }
  const shown = (chat: StoredChat) => chat.status === "candidate"
  return [...scores.entries()]
    .flatMap(([id, entry]) => {
      const chat = byId.get(id)
      if (!chat || !shown(chat)) return []
      const size = chat.members ? Math.log10(1 + chat.members) * 0.3 : 0
      const pages = [...(namedOn.get(id) ?? [])].filter((page) => !entry.why.some((why) => why.endsWith(`@${page}`)))
      const person = maybePerson(chat)
      const away = !person && offTopic(id, entry.text)
      return [
        {
          chat,
          score: Math.round((entry.score + size) * 100) / 100,
          why: [
            ...entry.why,
            ...pages.map((page) => `named on the t.me page of @${page}`),
            ...(person ? ["only an @name so far, not known to be a chat: often a person or a bot"] : []),
            ...(away ? ["only your chats name it, and its title, username, description and posts miss the topic"] : []),
          ],
          sources: [...(sources.get(id) ?? [])].sort(),
          maybePerson: person,
          offTopic: away,
        },
      ]
    })
    .sort(
      (a, b) =>
        Number(a.maybePerson) - Number(b.maybePerson) ||
        Number(a.offTopic) - Number(b.offTopic) ||
        b.score - a.score ||
        (b.chat.members ?? 0) - (a.chat.members ?? 0) ||
        a.chat.id - b.chat.id,
    )
}

/**
 * Stored posts that name the topic's words, the most words first, then the newest. A text reposted by many chats
 * or many times is one row: the best copy, with how many copies there were and in how many chats.
 */
export const rankPosts = (db: DiscoveryDb, terms: readonly string[], now: Date): RankedPost[] => {
  const matched = new Map<number, string[]>()
  for (const term of terms)
    for (const [, found] of postHits(db, term))
      for (const id of found.keys()) matched.set(id, [...(matched.get(id) ?? []), term])
  const posts = db.database.prepare("SELECT * FROM posts WHERE id = ?")
  const ranked = [...matched.entries()]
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
  const copies = new Map<string, { best: (typeof ranked)[number]; count: number; chats: Set<number> }>()
  for (const one of ranked) {
    const key = textKey(one.post.text)
    const group = copies.get(key) ?? { best: one, count: 0, chats: new Set<number>() }
    group.count++
    group.chats.add(one.chat.id)
    copies.set(key, group)
  }
  // An ad pasted into many chats outranked every real post (owner's run, 2026-12-14): each doubling of copies costs
  // as much as the post itself scored, so a text seen 92 times sits below any single post.
  return [...copies.values()]
    .map(({ best, count, chats }) => ({
      ...best,
      score: Math.round((best.score / (1 + Math.log2(count))) * 100) / 100,
      copies: count,
      copyChats: chats.size,
    }))
    .sort((a, b) => b.score - a.score)
}
