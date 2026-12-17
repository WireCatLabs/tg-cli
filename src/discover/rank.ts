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
  /** The cosine of what the chat is about to the nearest term; `null` when it was not ranked by meaning. */
  similarity?: number | null
}

export interface RankedPost {
  chat: StoredChat
  post: StoredPost
  score: number
  /** The topic's words the post has, as typed; its other forms count, so "чатам" stands for "чаты" too. */
  matched: string[]
  /** Telegram's post search returning it, and which words of which term it has. */
  why: string[]
  /** Posts with the same text, this one included, and the chats they were posted in. */
  copies: number
  copyChats: number
  /** The cosine of the post to the nearest term by meaning; `null` when nothing was ranked by meaning. */
  similarity: number | null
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

/** What a chat is about, by meaning: each chat's cosine to the topic, and which of them count as near. */
export interface ChatMeaning {
  cosine: ReadonlyMap<number, number>
  floor: number
  nearest: number
}

/**
 * Local ranking, nothing asked of Telegram: the topic's words in the title, the description and the stored posts
 * first; then Telegram's own search, the owner's chats that name it, the chats it is linked with, and a little for size.
 * With `meaning`, that order is joined with the order by meaning (reciprocal rank fusion, as `discover messages`), and
 * a chat near the topic is listed even when none of its words matched.
 */
export const rankChats = (
  db: DiscoveryDb,
  account: string,
  terms: readonly string[],
  meaning?: ChatMeaning,
): RankedChat[] => {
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
  // Meaning's order, among the candidates it could read; only the nearest ones count as on the topic.
  const meaningRank = new Map(
    [...(meaning?.cosine ?? [])]
      .filter(([id]) => byId.get(id)?.status === "candidate")
      .sort(([idA, a], [idB, b]) => b - a || idA - idB)
      .map(([id], index) => [id, index + 1]),
  )
  const near = (id: number) =>
    meaning !== undefined &&
    (meaning.cosine.get(id) ?? -1) >= meaning.floor &&
    (meaningRank.get(id) ?? Infinity) <= meaning.nearest
  const byWords = new Set(scores.keys())
  for (const id of meaningRank.keys()) if (near(id) && !scores.has(id)) scores.set(id, { score: 0, why: [], text: 0 })
  const tiers = (a: RankedChat, b: RankedChat) =>
    Number(a.maybePerson) - Number(b.maybePerson) || Number(a.offTopic) - Number(b.offTopic)
  const after = (a: RankedChat, b: RankedChat) => (b.chat.members ?? 0) - (a.chat.members ?? 0) || a.chat.id - b.chat.id
  const ranked = [...scores.entries()]
    .flatMap(([id, entry]) => {
      const chat = byId.get(id)
      if (!chat || !shown(chat)) return []
      const size = chat.members ? Math.log10(1 + chat.members) * 0.3 : 0
      const pages = [...(namedOn.get(id) ?? [])].filter((page) => !entry.why.some((why) => why.endsWith(`@${page}`)))
      const person = maybePerson(chat)
      const close = near(id)
      // A chat whose profile is near the topic in meaning is on it, though its words are not.
      const away = !person && !close && offTopic(id, entry.text)
      const cosine = meaning?.cosine.get(id)
      return [
        {
          chat,
          score: byWords.has(id) ? Math.round((entry.score + size) * 100) / 100 : 0,
          why: [
            ...entry.why,
            ...pages.map((page) => `named on the t.me page of @${page}`),
            ...(close && cosine !== undefined ? [`near in meaning to the topic: ${cosine.toFixed(2)}`] : []),
            ...(person ? ["only an @name so far, not known to be a chat: often a person or a bot"] : []),
            ...(away ? ["only your chats name it, and its title, username, description and posts miss the topic"] : []),
          ],
          sources: [...(sources.get(id) ?? [])].sort(),
          maybePerson: person,
          offTopic: away,
          ...(meaning ? { similarity: cosine === undefined ? null : Math.round(cosine * 10_000) / 10_000 } : {}),
        },
      ]
    })
    .sort((a, b) => tiers(a, b) || b.score - a.score || after(a, b))
  if (!meaning) return ranked
  // The tiers stay first: a chat that may be a person never rises above a known chat, whatever its meaning says.
  const wordRank = new Map(
    ranked.filter((one) => byWords.has(one.chat.id)).map((one, index) => [one.chat.id, index + 1]),
  )
  const fused = (id: number) => {
    const words = wordRank.get(id)
    const meant = meaningRank.get(id)
    return (words === undefined ? 0 : 1 / (RRF_K + words)) + (meant === undefined ? 0 : 1 / (RRF_K + meant))
  }
  return ranked
    .map((one) => ({ ...one, score: Math.round(fused(one.chat.id) * 100_000) / 100_000 }))
    .sort((a, b) => tiers(a, b) || b.score - a.score || after(a, b))
}

const WORD = /[\p{L}\p{N}_]+/gu

/** A term's words for the kept-post match; one- and two-letter words ("по", "a") only when nothing longer is left. */
export const wordsOf = (term: string): string[] => {
  const all = [...new Set(term.match(WORD) ?? [])]
  const long = all.filter((word) => word.length >= 3)
  return long.length > 0 ? long : all
}

/**
 * The start of a word that its other forms share: "чатам" finds "чаты", "дизайнера" finds "дизайнер". Cut by length,
 * not by a dictionary, so it works the same for any language; the trigram index needs at least three letters.
 */
export const stemOf = (word: string): string =>
  word.length >= 5 && /^\p{L}+$/u.test(word) ? word.slice(0, Math.max(3, Math.ceil(word.length * 0.6))) : word

/** A post that has most of a term's words counts: all of one or two words, more than half of three or more. */
const enoughOf = (words: number): number => (words <= 2 ? words : Math.floor(words / 2) + 1)

/** Telegram's own search found the post for the topic: worth half of a full local match, and never filtered out. */
const TELEGRAM_HIT = 1

/**
 * Kept posts on the topic, best first. A post Telegram's post search returned for one of the terms is always listed
 * (Telegram matched it, with word forms and order the local match may miss); any other kept post needs most of a
 * term's words, each word matched by its stem. Then the most words, then the newest. A text reposted by many chats
 * or many times is one row: the best copy, with how many copies there were and in how many chats.
 */
export const rankPosts = (db: DiscoveryDb, terms: readonly string[], now: Date): RankedPost[] => {
  const local = new Map<number, Map<string, string[]>>()
  const wordsByTerm = new Map(terms.map((term) => [term, wordsOf(term)]))
  for (const [term, words] of wordsByTerm)
    for (const word of words)
      for (const [, found] of postHits(db, stemOf(word)))
        for (const id of found.keys()) {
          const byTerm = local.get(id) ?? new Map<string, string[]>()
          byTerm.set(term, [...(byTerm.get(term) ?? []), word])
          local.set(id, byTerm)
        }
  const telegram = db.postHits(terms)
  const listed = new Set([
    ...telegram.keys(),
    ...[...local.entries()]
      .filter(([, byTerm]) =>
        [...byTerm.entries()].some(([term, found]) => found.length >= enoughOf(wordsByTerm.get(term)?.length ?? 0)),
      )
      .map(([id]) => id),
  ])
  const quoted = (words: readonly string[]) => words.map((word) => `"${word}"`).join(", ")
  const posts = db.database.prepare("SELECT * FROM posts WHERE id = ?")
  const ranked = [...listed]
    .flatMap((id) => {
      const byTerm = local.get(id) ?? new Map<string, string[]>()
      const queries = telegram.get(id) ?? []
      let points = queries.length > 0 ? TELEGRAM_HIT : 0
      const why = queries.map((query) => `Telegram's post search returned it for "${query}"`)
      for (const [term, found] of byTerm) {
        const total = wordsByTerm.get(term)?.length ?? found.length
        points += (2 * found.length) / total
        why.push(
          total === 1 && found[0] === term
            ? `has "${term}"`
            : `has ${quoted(found)}: ${found.length} of ${total} words of "${term}"`,
        )
      }
      const words = [...new Set([...byTerm.values()].flat())]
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
      return [{ chat, post, score: Math.round((points + fresh) * 100) / 100, matched: words, why }]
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
      similarity: null,
    }))
    .sort((a, b) => b.score - a.score)
}

/** Reciprocal rank fusion's constant: a rank's weight is 1 / (60 + rank). Fixed before the prototype was scored. */
const RRF_K = 60

/**
 * Words and meaning together, by reciprocal rank fusion of the word ranking and the cosine ranking (prototype,
 * 2026-12-15: 12 leads in the top 10 of 6 owner queries against 8 by words, and no query worse). Copies are joined by
 * `textKey` on both sides. A post the words missed is listed when it is nearer than `floor` and among the `nearest`
 * texts. A copied text's meaning rank counts `1 + log2(copies)` times less, as its word score does: an ad posted 92
 * times stays below single posts.
 */
export const fusePosts = (
  db: DiscoveryDb,
  words: readonly RankedPost[],
  cosine: ReadonlyMap<number, number>,
  { floor, nearest }: { floor: number; nearest: number },
): RankedPost[] => {
  const rows = db.database.prepare("SELECT * FROM posts WHERE id = ?")
  const groups = new Map<string, { id: number; cosine: number; count: number; chats: Set<number> }>()
  for (const [id, value] of cosine) {
    const row = rows.get(id)
    if (!row) continue
    const key = textKey(String(row.text))
    const group = groups.get(key) ?? { id, cosine: value, count: 0, chats: new Set<number>() }
    if (value > group.cosine) Object.assign(group, { id, cosine: value })
    group.count++
    group.chats.add(Number(row.chat_id))
    groups.set(key, group)
  }
  const meaningRank = new Map(
    [...groups.entries()]
      .sort(([, a], [, b]) => b.cosine - a.cosine || a.id - b.id)
      .map(([key], index) => [key, index + 1]),
  )
  const wordRank = new Map(words.map((one, index) => [textKey(one.post.text), index + 1]))
  const fused = (key: string) => {
    const byWords = wordRank.get(key)
    const byMeaning = meaningRank.get(key)
    const group = groups.get(key)
    return (
      (byWords === undefined ? 0 : 1 / (RRF_K + byWords)) +
      (byMeaning === undefined || !group ? 0 : 1 / (RRF_K + byMeaning) / (1 + Math.log2(group.count)))
    )
  }
  const near = (value: number) => `near in meaning to the topic: ${value.toFixed(2)}`
  const listed: RankedPost[] = words.map((one) => {
    const group = groups.get(textKey(one.post.text))
    if (!group) return one
    const why = group.cosine >= floor ? [...one.why, near(group.cosine)] : one.why
    return { ...one, why, similarity: round(group.cosine) }
  })
  for (const [key, group] of groups) {
    if (wordRank.has(key) || group.cosine < floor || (meaningRank.get(key) ?? Infinity) > nearest) continue
    const row = rows.get(group.id)
    const chat = row ? db.chat(Number(row.chat_id)) : undefined
    if (!row || chat?.status !== "candidate") continue
    listed.push({
      chat,
      post: {
        chatId: chat.id,
        postId: Number(row.post_id),
        postedAt: row.posted_at === null ? null : String(row.posted_at),
        text: String(row.text),
        views: row.views === null ? null : Number(row.views),
      },
      score: 0,
      matched: [],
      why: [near(group.cosine)],
      copies: group.count,
      copyChats: group.chats.size,
      similarity: round(group.cosine),
    })
  }
  const order = new Map(listed.map((one) => [one, fused(textKey(one.post.text))]))
  return listed
    .map((one) => ({ one, value: order.get(one) ?? 0 }))
    .sort((a, b) => b.value - a.value)
    .map(({ one, value }) => ({ ...one, score: Math.round(value * 100_000) / 100_000 }))
}

const round = (value: number) => Math.round(value * 10_000) / 10_000
