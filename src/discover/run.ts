import { isCliError } from "@wirecat/cli-base"
import type { CacheDatabase } from "@wirecat/cli-core"
import { type CallBudget, DiscoveryStopped } from "./budget.js"
import type { ChatFacts, DiscoveryDb, StoredChat } from "./db.js"
import type { ChatReference } from "./links.js"
import { MEANING_FLOOR, MEANING_NEAREST, type Nearness, nearness, type OpenPostEmbedder } from "./meaning.js"
import { type Membership, membershipOf, scanOwnChats } from "./own-chats.js"
import type { DiscoveryTelegram, PostCursor, PostPage, PostSearchQuota, PublicChat } from "./port.js"
import { fusePosts, type RankedPost, rankChats, rankPosts, termsOf, textKey, topicKey } from "./rank.js"
import type { WebCard } from "./web.js"

export interface Stopped {
  reason: DiscoveryStopped["reason"]
  message: string
  resumeAt?: string
}

/** What a run did, beside what it found: the owner sees every call it made and why it stopped. */
export interface RunReport {
  ownChats: { scanned: boolean; candidates: number }
  telegramCalls: number
  previews: number
  /** Telegram stopped the run. */
  stopped?: Stopped
  /** t.me stopped the previews; Telegram's own steps went on. */
  previewsStopped?: string
}

export interface Online {
  telegram: DiscoveryTelegram
  budget: CallBudget
}

export interface DiscoverChatsOptions {
  db: DiscoveryDb
  account: string
  terms: readonly string[]
  /** The owner's message store, read-only; absent when this profile has none yet. */
  store?: CacheDatabase
  online?: Online
  web?: (username: string) => Promise<WebCard | undefined>
  /** Telegram search results per word. */
  searchLimit: number
  previews: number
  seeds: number
  depth: number
  /** A preview fetched within this many days is not fetched again. */
  previewMaxAgeDays: number
  now: () => Date
  note: (line: string) => void
}

const SEARCH_LIMIT_MAX = 50

const factsOf = (chat: PublicChat, membership: Membership): ChatFacts => ({
  telegramId: chat.telegramId,
  ...(chat.username ? { username: chat.username } : {}),
  kind: chat.kind,
  title: chat.title,
  ...(chat.members === undefined ? {} : { members: chat.members }),
  joined:
    chat.joined ||
    membership.telegramIds.has(chat.telegramId) ||
    (chat.username !== undefined && membership.usernames.has(chat.username)),
  ...(chat.left ? { left: true } : {}),
})

const referenceFacts = (reference: ChatReference, membership: Membership): ChatFacts =>
  "username" in reference
    ? { username: reference.username, joined: membership.usernames.has(reference.username) }
    : { invite: reference.invite }

/** The online steps that ask Telegram; a stop ends them and leaves what was found so far. */
const online = async <T>(report: RunReport, work: () => Promise<T>): Promise<T | undefined> => {
  if (report.stopped) return undefined
  try {
    return await work()
  } catch (error) {
    if (error instanceof DiscoveryStopped) {
      report.stopped = {
        reason: error.reason,
        message: error.message,
        ...(error.resumeAt ? { resumeAt: error.resumeAt } : {}),
      }
      return undefined
    }
    throw error
  }
}

const scanOwn = (options: DiscoverChatsOptions, membership: Membership, report: RunReport) => {
  const { db, account, terms, store } = options
  if (!store) return
  const key = topicKey(terms)
  db.forgetOwnMentions(account, key)
  for (const found of scanOwnChats(store, account, terms)) {
    // An invite link seen in the owner's chats may be a private chat's; it is not public and is not listed.
    if ("invite" in found.reference) continue
    const facts =
      "telegramId" in found.reference
        ? {
            telegramId: found.reference.telegramId,
            kind: "channel" as const,
            ...(found.reference.title ? { title: found.reference.title } : {}),
            joined: membership.telegramIds.has(found.reference.telegramId),
          }
        : referenceFacts(found.reference, membership)
    const chat = db.saveChat(facts)
    db.observe(chat.id, account, {
      source: "own_chats",
      query: key,
      mentions: found.mentions,
      chats: found.chats,
      lastMentionedAt: found.lastMentionedAt,
      topicHits: found.topicHits,
      via: found.via,
    })
    report.ownChats.candidates++
  }
  report.ownChats.scanned = true
}

const preview = async (options: DiscoverChatsOptions, membership: Membership, report: RunReport) => {
  const { db, account, terms, web, previews, previewMaxAgeDays, now } = options
  if (!web || previews <= 0) return
  const fresh = now().getTime() - previewMaxAgeDays * 86_400_000
  // rankChats puts names that may be people last, so a preview reaches them only when nothing else is left.
  const due = rankChats(db, account, terms)
    .map((ranked) => ranked.chat)
    .filter((chat) => chat.username && (!chat.cardFetchedAt || Date.parse(chat.cardFetchedAt) < fresh))
    .slice(0, previews)
  for (const chat of due) {
    let card: WebCard | undefined
    try {
      card = await web(chat.username as string)
    } catch (error) {
      if (isCliError(error) && error.code === "provider_error" && /^t\.me answered HTTP/.test(error.message)) {
        options.note(`preview of @${chat.username} skipped: ${error.message}`)
        continue
      }
      report.previewsStopped = isCliError(error) ? error.message : "t.me did not answer"
      options.note(`previews stopped: ${report.previewsStopped}`)
      return
    }
    report.previews++
    db.markCardFetched(chat.id)
    if (!card) {
      db.markStatus(chat.id, "missing")
      continue
    }
    if (card.kind === "person") {
      db.markStatus(chat.id, "person")
      continue
    }
    const saved = db.saveChat({
      username: card.username,
      kind: card.kind,
      ...(card.title ? { title: card.title } : {}),
      ...(card.description ? { description: card.description } : {}),
      ...(card.members === undefined ? {} : { members: card.members }),
      ...(card.telegramId ? { telegramId: card.telegramId } : {}),
    })
    db.observe(saved.id, account, { source: "web_preview" })
    db.savePosts(saved.id, card.posts, "web_preview")
    for (const reference of card.links) {
      if ("username" in reference && reference.username === card.username) continue
      const linked = db.saveChat(referenceFacts(reference, membership))
      db.observe(linked.id, account, { source: "mentioned_on_preview", query: card.username })
      db.connect(saved.id, linked.id, "link", account)
    }
    for (const username of card.forwards) {
      if (username === card.username) continue
      const source = db.saveChat({ username, joined: membership.usernames.has(username) })
      db.observe(source.id, account, { source: "forwarded_on_preview", query: card.username })
      db.connect(source.id, saved.id, "forward", account)
    }
  }
}

const expand = async (options: DiscoverChatsOptions, membership: Membership, expanded: Set<number>) => {
  const { db, account, terms, seeds } = options
  if (!options.online || seeds <= 0) return
  const picked = rankChats(db, account, terms)
    .map((ranked) => ranked.chat)
    .filter((chat) => !expanded.has(chat.id) && (chat.telegramId || chat.username))
    .slice(0, seeds)
  for (const seed of picked) {
    expanded.add(seed.id)
    try {
      await expandOne(options, membership, seed)
    } catch (error) {
      if (!isCliError(error) || !SKIPPED.has(error.code)) throw error
      // Asked again next run, an unknown name only spends the call most likely to bring a long wait.
      if (error.code === "not_found") db.markStatus(seed.id, "missing")
      options.note(`skipped ${seed.username ? `@${seed.username}` : `chat ${seed.telegramId}`}: ${error.message}`)
    }
  }
}

/** A chat gone private, renamed or refused is one seed less, not the end of the run. */
const SKIPPED = new Set(["not_found", "permission_error", "provider_error", "validation_error"])

const expandOne = async (options: DiscoverChatsOptions, membership: Membership, seed: StoredChat) => {
  const { db, account, terms } = options
  const { telegram, budget } = options.online as Online
  const key = topicKey(terms)
  // A seed picked before the others ran may have learned its id from them, or merged into another row.
  let current = db.chat(seed.id) ?? (seed.username ? db.chatByUsername(seed.username) : undefined)
  if (current?.status !== "candidate") return
  if (!current.telegramId && current.username) {
    const username = current.username
    const resolved = await budget.call(() => telegram.resolveUsername(username))
    if (!resolved) {
      db.markStatus(current.id, "person")
      return
    }
    current = db.saveChat(factsOf(resolved, membership))
  }
  const from = current.id
  const telegramId = current.telegramId as string
  if (current.kind !== "group") {
    const recommended = await budget.call(() => telegram.recommendations(telegramId))
    for (const chat of recommended) {
      const saved = db.saveChat(factsOf(chat, membership))
      db.observe(saved.id, account, { source: "recommendation", query: key })
      db.connect(from, saved.id, "recommendation", account)
    }
  }
  const full = await budget.call(() => telegram.fullChannel(telegramId))
  db.saveChat({
    telegramId,
    ...(full.about ? { description: full.about } : {}),
    ...(full.members === undefined ? {} : { members: full.members }),
    // A group that unpinned its rules has none to read any more.
    ...(current.kind === "group" && full.pinnedId === undefined ? { pinned: null } : {}),
  })
  if (full.linked) {
    const linked = db.saveChat(factsOf(full.linked, membership))
    db.observe(linked.id, account, { source: "linked_chat", query: key })
    db.connect(from, linked.id, "linked_chat", account)
  }
  // A group's rules on ads are mostly in its pinned message: one more paced call, for groups only, and no join. Saved
  // last, so a stop here keeps what the call before it found.
  const pinnedId = full.pinnedId
  if (current.kind !== "group" || pinnedId === undefined) return
  try {
    const pinned = await budget.call(() => telegram.messageText(telegramId, pinnedId))
    db.saveChat({ telegramId, pinned: pinned ?? null })
  } catch (error) {
    // An unreadable pinned message leaves the rules as they were; it says nothing about the chat itself.
    if (!isCliError(error) || !SKIPPED.has(error.code)) throw error
  }
}

/**
 * `discover chats`: the owner's own chats first (no request at all), then Telegram's search for each word, previews
 * of the best candidates on t.me, and one or two hops of recommendations and discussion groups from the best channels.
 */
export const discoverChats = async (options: DiscoverChatsOptions): Promise<RunReport> => {
  const { db, account, terms, store } = options
  const report: RunReport = { ownChats: { scanned: false, candidates: 0 }, telegramCalls: 0, previews: 0 }
  const membership = store
    ? membershipOf(store, account)
    : { usernames: new Set<string>(), telegramIds: new Set<string>() }
  scanOwn(options, membership, report)
  const tools = options.online
  if (tools) {
    const limit = Math.min(options.searchLimit, SEARCH_LIMIT_MAX)
    await online(report, async () => {
      for (const term of terms) {
        const found = await tools.budget.call(() => tools.telegram.searchPublic(term, limit))
        for (const chat of found) {
          const saved = db.saveChat(factsOf(chat, membership))
          db.observe(saved.id, account, { source: "contacts_search", query: term })
        }
      }
    })
  }
  await preview(options, membership, report)
  const expanded = new Set<number>()
  for (let hop = 0; hop < options.depth; hop++) await online(report, () => expand(options, membership, expanded))
  report.telegramCalls = tools?.budget.calls ?? 0
  return report
}

export interface PostSearch {
  query: string
  /** The most Stars the owner allows this one search to cost; absent, only a free search runs. */
  allowStars?: number
  limit: number
  /** At most this many pages of a free search; each is one call to Telegram. */
  pages?: number
}

export interface PostSearchReport {
  telegramCalls: number
  quota?: { free: boolean; remains: number; totalDaily: number; stars: number; waitTill?: string }
  /** Whether `quota` is Telegram's count after the search; else it is the one read before it. */
  quotaAfterSearch: boolean
  searched: boolean
  found: number
  /** Different texts among the posts found; a repost counts once. */
  distinct: number
  pages: number
  /** Why a later page was not read, when one failed. */
  pagesStopped?: string
  /** Stars this search was allowed to cost; 0 for a free one. */
  starsPaid: number
  /** Why the live search did not run, when it did not. */
  skipped?: string
  stopped?: Stopped
}

/**
 * Pages of one free post search. Telegram's docs say later pages never use a free search or Stars; reposted ads can
 * fill a whole page, so more pages are read while they bring new texts. A paid search reads one page: the docs do
 * not say whether a later page must carry the price again.
 */
const POST_PAGES_MAX = 3

const quotaReport = (quota: PostSearchQuota): NonNullable<PostSearchReport["quota"]> => ({
  free: quota.free,
  remains: quota.remains,
  totalDaily: quota.totalDaily,
  stars: quota.stars,
  ...(quota.waitTill ? { waitTill: quota.waitTill } : {}),
})

/**
 * `discover messages --online`: Telegram's search over public channels' posts. The quota is asked first, every
 * time; a search that costs Stars runs only within `allowStars`, so nothing is spent unasked.
 */
export const searchPostsLive = async (
  db: DiscoveryDb,
  account: string,
  { telegram, budget }: Online,
  search: PostSearch,
  membership: Membership,
): Promise<PostSearchReport> => {
  const report: PostSearchReport = {
    telegramCalls: 0,
    quotaAfterSearch: false,
    searched: false,
    found: 0,
    distinct: 0,
    pages: 0,
    starsPaid: 0,
  }
  const asWell: RunReport = { ownChats: { scanned: false, candidates: 0 }, telegramCalls: 0, previews: 0 }
  // Kept as a term of the ranking is written, so the posts Telegram returned are found again by it on every page.
  const [query = search.query] = termsOf(search.query)
  await online(asWell, async () => {
    let quota: Awaited<ReturnType<DiscoveryTelegram["postSearchQuota"]>>
    try {
      quota = await budget.call(() => telegram.postSearchQuota(search.query))
    } catch (error) {
      // Post search needs Telegram Premium; without it the kept posts still answer.
      if (!isCliError(error) || error.code !== "permission_error") throw error
      report.skipped = `Telegram's post search is not open to this account: ${error.message}`
      return
    }
    report.quota = quotaReport(quota)
    if (!quota.free) {
      if (search.allowStars === undefined) {
        report.skipped =
          `the free searches for today are used up; this one costs ${quota.stars} Stars — ` +
          `add --allow-stars ${quota.stars} to pay at most that`
        return
      }
      if (quota.stars > search.allowStars) {
        report.skipped = `this search costs ${quota.stars} Stars, more than --allow-stars ${search.allowStars}`
        return
      }
    }
    const texts = new Set<string>()
    let after: PostCursor | undefined
    const pages = quota.free ? Math.min(search.pages ?? POST_PAGES_MAX, POST_PAGES_MAX) : 1
    for (let page = 0; page < pages; page++) {
      const cursor = after
      let found: PostPage
      try {
        found = await budget.call(() =>
          telegram.searchPosts(search.query, {
            limit: search.limit,
            ...(quota.free ? {} : { stars: quota.stars }),
            ...(cursor ? { after: cursor } : {}),
          }),
        )
      } catch (error) {
        if (!isCliError(error)) throw error
        if (page > 0) {
          report.pagesStopped = error.message
          return
        }
        if (error.code !== "permission_error") throw error
        report.skipped = `Telegram's post search is not open to this account: ${error.message}`
        return
      }
      report.pages++
      if (page === 0) {
        report.searched = true
        if (!quota.free) report.starsPaid = quota.stars
      }
      if (found.quotaAfter) {
        report.quota = quotaReport(found.quotaAfter)
        report.quotaAfterSearch = true
      }
      const before = texts.size
      for (const post of found.posts) {
        const chat = db.saveChat(factsOf(post.chat, membership))
        db.observe(chat.id, account, { source: "search_posts", query })
        db.savePosts(
          chat.id,
          [{ postId: post.postId, postedAt: post.postedAt, text: post.text, views: post.views ?? null }],
          "search_posts",
          query,
        )
        texts.add(textKey(post.text))
        report.found++
      }
      report.distinct = texts.size
      if (!found.next || texts.size === before || texts.size >= search.limit) return
      after = found.next
    }
  })
  if (asWell.stopped) report.stopped = asWell.stopped
  report.telegramCalls = budget.calls
  return report
}

export interface FoundPosts {
  ranked: RankedPost[]
  /** How the meaning half went: absent when it was not asked for. */
  meaning?: Nearness
}

/** The kept posts by their words, and by meaning too when a model can be opened; by words alone when not. */
export const discoverPosts = async (
  db: DiscoveryDb,
  terms: readonly string[],
  now: Date,
  meaning?: { open: OpenPostEmbedder; note: (line: string) => void },
): Promise<FoundPosts> => {
  const words = rankPosts(db, terms, now)
  if (!meaning) return { ranked: words }
  const near = await nearness(db, terms, meaning.open, meaning.note)
  if ("unavailable" in near) return { ranked: words, meaning: near }
  return {
    ranked: fusePosts(db, words, near.cosine, { floor: MEANING_FLOOR, nearest: MEANING_NEAREST }),
    meaning: near,
  }
}
