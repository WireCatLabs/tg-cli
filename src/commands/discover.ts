import { existsSync } from "node:fs"
import { CliError } from "@wirecat/cli-base"
import { annotate } from "@wirecat/cli-base/commands"
import {
  asFirstWord,
  DEFAULT_PACE,
  environmentOf,
  FETCH,
  FloodMemory,
  floodPathFor,
  fromFile,
  openCache,
  Pacer as ProfilePacer,
  pacePathFor,
  pagedList,
  pageOf,
  renderAnswer,
  runsLong,
  storePath,
  waitForTurn,
  withPaging,
} from "@wirecat/cli-core"
import { Command, InvalidArgumentError } from "commander"
import { TG } from "../app.js"
import type { Nearness } from "../discover/meaning.js"
import type { Stopped } from "../discover/run.js"
import { type Adapter, type CommandContext, type Environment, forCommand } from "./context.js"

// Pacing, retries and up to 50 previews at a few seconds each outlast a one-shot command's default deadline.
export const DISCOVER_LIMIT_MS = 30 * 60_000

/** Seconds between two discovery calls to Telegram, before jitter (owner, 2026-12-14: a pace, not a hard cap). */
export const DEFAULT_PACE_SECONDS = 3
export const DEFAULT_DAILY_CAP = 200
const WEB_PACE_SECONDS = 2.5
const PREVIEW_MAX_AGE_DAYS = 7

export const wholeNumber =
  (min: number, max: number) =>
  (value: string): number => {
    const number = Number(value)
    if (!Number.isInteger(number) || number < min || number > max)
      throw new InvalidArgumentError(`has to be a whole number from ${min} to ${max}`)
    return number
  }

export const listOf = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((word) => word.trim())
    .filter((word) => word.length > 0)

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** The profile's `discover_pace` and `discover_daily_cap`, else the defaults. */
const paceOf = (context: CommandContext) => ({
  paceSeconds: fromFile(context.settings, "discover_pace", DEFAULT_PACE_SECONDS).value,
  dailyCap: fromFile(context.settings, "discover_daily_cap", DEFAULT_DAILY_CAP).value,
})

const commandFor = (context: CommandContext, words: string) => `tg ${asFirstWord(context.profile)}${words}`

export const stoppedNote = (stopped: Stopped): string =>
  stopped.resumeAt ? `${stopped.message} (resume after ${stopped.resumeAt})` : stopped.message

const openTools = async (command: Command, context: CommandContext, account: string, online: boolean) => {
  const environment = environmentOf<Environment>(command)
  const sleep = environment.sleep ?? realSleep
  const [{ DiscoveryDb, discoveryPath }, { CallBudget }, { Pacer, webReader }] = await Promise.all([
    import("../discover/db.js"),
    import("../discover/budget.js"),
    import("../discover/web.js"),
  ])
  const db = await DiscoveryDb.open(discoveryPath(context.env))
  let store: Awaited<ReturnType<typeof openCache>> | undefined
  let adapter: Adapter | undefined
  const close = async () => {
    await adapter?.close().catch(() => {})
    store?.close()
    db.close()
  }
  try {
    // MessageStore keeps its database to itself; this second handle only reads links and memberships.
    const ownPath = storePath(context.env)
    store = existsSync(ownPath) ? await openCache(ownPath) : undefined
    store?.exec("PRAGMA query_only = 1")
    const { paceSeconds, dailyCap } = paceOf(context)
    const { requestsPerMinute: perMinute = DEFAULT_PACE.perMinute } = context.settings
    const profilePace = new ProfilePacer(pacePathFor(TG, context.profile, context.env), { ...DEFAULT_PACE, perMinute })
    const { warn } = context.renderer
    const budget = new CallBudget({
      db,
      account,
      dailyCap,
      pacer: new Pacer(paceSeconds * 1000, sleep),
      shared: {
        turn: () => waitForTurn(profilePace, { name: "Telegram", operation: "discover", warn, sleep }),
        hold: (waitMs) =>
          profilePace.holdFor(waitMs).catch((error) => {
            warn(`could not hold this profile's other commands: ${error instanceof Error ? error.message : error}`)
          }),
      },
      flood: new FloodMemory(floodPathFor(TG, context.profile, context.env)),
      sleep,
    })
    const owed = budget.owed()
    let telegram: ReturnType<NonNullable<Adapter["discovery"]>> | undefined
    if (online && owed)
      context.renderer.warn(`Telegram asked this account to wait until ${owed}; only local sources run`)
    else if (online) {
      adapter = await context.connect()
      context.track(adapter)
      if (!adapter.discovery) throw new CliError("provider_error", "this connection cannot search Telegram's directory")
      telegram = adapter.discovery()
    }
    const web = webReader({
      ...(environment.webFetch ? { fetch: environment.webFetch } : {}),
      pacer: new Pacer(WEB_PACE_SECONDS * 1000, sleep),
    })
    return { db, store, account, budget, telegram, web, close }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * What both subcommands share: the discovery file, the owner's store read-only, and — when asked — one Telegram
 * connection, tracked before its first call so `--timeout` can close it.
 */
export const withDiscovery = async <T>(
  command: Command,
  context: CommandContext,
  online: boolean,
  work: (tools: Awaited<ReturnType<typeof openTools>>) => Promise<T>,
): Promise<T> =>
  context.withStore(
    async (_store, account) => {
      const tools = await openTools(command, context, account.account, online)
      try {
        return await work(tools)
      } finally {
        await tools.close()
      }
    },
    { readOnly: true },
  )

const trimmed = (text: string | null, length: number) =>
  text === null ? null : text.length > length ? `${text.slice(0, length - 1)}…` : text

/** The local model both subcommands rank by meaning with; tests hand in a stand-in. */
const meaningModel = async (command: Command, context: CommandContext) => {
  const { MEANING_MODEL } = await import("../discover/meaning.js")
  return (
    environmentOf<Environment>(command).postEmbedder ??
    (async () => {
      const { openMeetingEmbedder } = await import("@wirecat/cli-core")
      return openMeetingEmbedder(MEANING_MODEL, { env: context.env })
    })
  )
}

/** Why the answer was ranked by words alone, and how to add meaning; `undefined` when meaning took part. */
const wordsOnlyNote = (context: CommandContext, meaning: Nearness | undefined): string | undefined =>
  meaning && "unavailable" in meaning
    ? `ranked by words only: ${meaning.model} could not rank by meaning (${meaning.unavailable})` +
      (meaning.notInstalled
        ? `; \`${commandFor(context, `models download ${meaning.model}`)}\` adds ranking by meaning`
        : "")
    : undefined

const chatsSubcommand = (discover: Command) =>
  runsLong(
    annotate(withPaging(discover.command("chats")), {
      output: { entity: "discovered_chat" },
      effects: FETCH,
      examples: [
        `tg personal discover chats "дизайнер" --also "designer,UI/UX"`,
        `tg personal discover chats "freelance valencia" --offline`,
      ],
    })
      .summary("public channels and groups about a topic that this account is not in")
      .description(
        "public channels and groups about a topic that this account is not in, each with why it matched and where it " +
          "was found. Sources: links, @names and forwards in your own stored chats (no request), Telegram's search " +
          "by title and username for the topic and each --also word, t.me previews of the best candidates, and " +
          "channels Telegram recommends next to the best channels, with their discussion groups. Ranked by words and " +
          "sources and, when the e5-small model is downloaded, by what each chat is about, on this computer; each " +
          "result says whether the chat's rules let a stranger post there. Calls to Telegram " +
          "are paced by the discover_pace setting (seconds, default 3) and stop at discover_daily_cap a day (default " +
          "200) or at the first wait over a minute. Everything found is kept in discovery.db beside the store, never " +
          "in it. Joins and sends nothing; --offline and --page 2 on rank what is kept",
      )
      .argument("<topic>", "what to look for, as people would write it in a title or a post")
      .option("--also <words>", "more words for the same topic, comma-separated; each is searched as it is written")
      .option(
        "--max-chats <n>",
        "at most this many of the best channels asked for similar channels and their discussion group",
        wholeNumber(0, 20),
        5,
      )
      .option("--depth <n>", "hops of recommendations: 1, or 2 for the neighbours of neighbours", wholeNumber(1, 2), 1)
      .option(
        "--max-pages <pages>",
        "at most this many t.me previews read, without a login (0: none)",
        wholeNumber(0, 50),
        20,
      )
      .action(async function (this: Command, topic: string) {
        const context = forCommand(this)
        const options = this.opts<{ also?: string; maxChats: number; depth: number; maxPages: number }>()
        const { termsOf } = await import("../discover/rank.js")
        const terms = termsOf(topic, listOf(options.also))
        const { page } = context.settings
        const { limit, offset } = pageOf(context.settings)
        const online = !context.settings.offline && page === 1
        const answer = await withDiscovery(this, context, online, async (tools) => {
          const { discoverChats } = await import("../discover/run.js")
          const { discoverChatsRanked } = await import("../discover/chat-meaning.js")
          const report = await discoverChats({
            db: tools.db,
            account: tools.account,
            terms,
            ...(tools.store ? { store: tools.store } : {}),
            ...(tools.telegram ? { online: { telegram: tools.telegram, budget: tools.budget } } : {}),
            ...(online ? { web: tools.web } : {}),
            searchLimit: 20,
            previews: options.maxPages,
            seeds: options.maxChats,
            depth: options.depth,
            previewMaxAgeDays: PREVIEW_MAX_AGE_DAYS,
            now: () => new Date(),
            note: (line) => context.renderer.warn(line),
          })
          const found = await discoverChatsRanked(tools.db, tools.account, terms, {
            open: await meaningModel(this, context),
            note: (line) => context.renderer.warn(line),
          })
          return { report, ...found }
        })
        const { report, ranked, meaning } = answer
        const { postingOf } = await import("../discover/posting.js")
        const wordsOnly = wordsOnlyNote(context, meaning)
        if (wordsOnly) context.renderer.warn(wordsOnly)
        const items = ranked.slice(offset, offset + limit).map((one, index) => {
          const { chat } = one
          const posting = postingOf(chat)
          const link = chat.username
            ? `https://t.me/${chat.username}`
            : chat.invite
              ? `https://t.me/+${chat.invite}`
              : null
          const name = chat.username ? `@${chat.username}` : chat.telegramId
          return {
            rank: offset + index + 1,
            title: chat.title,
            username: chat.username,
            link,
            telegram_id: chat.telegramId,
            kind: chat.kind,
            members: chat.members,
            language: chat.language,
            description: trimmed(chat.description, 300),
            score: one.score,
            why: one.why,
            sources: one.sources,
            maybe_person: one.maybePerson,
            off_topic: one.offTopic,
            similarity: one.similarity ?? null,
            posting: posting.posting,
            posting_rule: posting.rule,
            first_seen: chat.firstSeen,
            last_seen: chat.lastSeen,
            // A bare -100… id would read as an option, so it goes after `--`.
            read: name
              ? commandFor(context, `messages sync --last 100 ${name.startsWith("-") ? `-- ${name}` : name}`)
              : null,
            join: link ? commandFor(context, `chats join ${link}`) : null,
          }
        })
        if (online)
          context.renderer.warn(
            `${report.telegramCalls} call${report.telegramCalls === 1 ? "" : "s"} to Telegram, ${report.previews} t.me ` +
              `preview${report.previews === 1 ? "" : "s"}` +
              (report.ownChats.scanned ? `, ${report.ownChats.candidates} chats named in your own chats` : ""),
          )
        if (report.stopped) context.renderer.warn(stoppedNote(report.stopped))
        const missing = [
          ...(report.stopped ? [{ field: "items", why: stoppedNote(report.stopped) }] : []),
          ...(report.previewsStopped ? [{ field: "items", why: `previews stopped: ${report.previewsStopped}` }] : []),
          ...(wordsOnly ? [{ field: "similarity", why: wordsOnly }] : []),
        ]
        renderAnswer(
          this,
          context,
          pagedList("discover chats", context.settings, {
            items,
            hasMore: ranked.length > offset + limit,
            args: { topic, also: options.also },
            ...(missing.length > 0 ? { missing } : {}),
          }),
          () =>
            items.length === 0
              ? ""
              : `${items
                  .map(
                    (item) =>
                      `${String(item.rank).padStart(3)}. ${item.link ?? item.telegram_id ?? ""}  ${item.kind}` +
                      `${item.members === null ? "" : `  ${item.members} members`}  ${item.title ?? ""}\n` +
                      `     why: ${item.why.join("; ")}\n     found by: ${item.sources.join(", ") || (item.why.every((why) => why.startsWith("near in meaning")) ? "meaning" : "links")}` +
                      (item.kind === "channel"
                        ? ""
                        : `\n     posting: ${item.posting}${item.posting_rule ? ` (${item.posting_rule})` : ""}`),
                  )
                  .join("\n")}\n`,
        )
        if (items.length === 0 && context.format === "pretty")
          context.renderer.note(
            online
              ? "nothing matched — try more words with --also, or a word people put in a group's title"
              : "nothing kept matches — run it without --offline to ask Telegram",
          )
      }),
    { limitMs: DISCOVER_LIMIT_MS },
  )

const messagesSubcommand = (discover: Command) =>
  runsLong(
    annotate(withPaging(discover.command("messages")), {
      output: { entity: "discovered_post" },
      effects: FETCH,
      examples: [
        `tg personal discover messages "ищу дизайнера" --also "нужен дизайнер"`,
        `tg personal discover messages "need a designer" --online`,
      ],
    })
      .summary("posts about a topic in public channels this account is not in")
      .description(
        "posts about a topic in public channels this account is not in, each with its t.me link. Searches the posts " +
          "kept in discovery.db (filled by `discover chats` previews), ranked by their words and, when the e5-small " +
          "model is downloaded, by meaning too, on this computer; --online also asks Telegram's search over all " +
          "public channels' posts, which needs Telegram Premium and has a free daily quota. A search past the quota " +
          "costs Stars and runs only with --allow-stars, at most that many; an agent over MCP never spends Stars",
      )
      .argument("<topic>", "words a post would contain")
      .option("--also <words>", "more words for the same topic, comma-separated; searched in the kept posts only")
      .option("--online", "also ask Telegram's post search for the topic; its quota is checked first, every time")
      .option(
        "--allow-stars <max>",
        "with --online: pay up to this many Stars when today's free searches are used up",
        wholeNumber(1, 100_000),
      )
      .action(async function (this: Command, topic: string) {
        const context = forCommand(this)
        const options = this.opts<{ also?: string; online?: boolean; allowStars?: number }>()
        if (options.allowStars !== undefined && !options.online)
          throw new CliError("validation_error", "--allow-stars applies to --online only")
        if (options.allowStars !== undefined && context.agent)
          throw new CliError(
            "permission_error",
            "Stars are spent only from a terminal: an agent over MCP runs the free searches alone",
          )
        if (options.online && context.settings.offline)
          throw new CliError("validation_error", "--online asks Telegram; it cannot run with --offline")
        const { termsOf } = await import("../discover/rank.js")
        const terms = termsOf(topic, listOf(options.also))
        const { page } = context.settings
        const { limit, offset } = pageOf(context.settings)
        const live = options.online === true && page === 1
        const answer = await withDiscovery(this, context, live, async (tools) => {
          const { searchPostsLive, discoverPosts } = await import("../discover/run.js")
          const { membershipOf } = await import("../discover/own-chats.js")
          const membership = tools.store
            ? membershipOf(tools.store, tools.account)
            : { usernames: new Set<string>(), telegramIds: new Set<string>() }
          const search = tools.telegram
            ? await searchPostsLive(
                tools.db,
                tools.account,
                { telegram: tools.telegram, budget: tools.budget },
                {
                  query: topic,
                  limit: 50,
                  ...(options.allowStars === undefined ? {} : { allowStars: options.allowStars }),
                },
                membership,
              )
            : undefined
          const found = await discoverPosts(tools.db, terms, new Date(), {
            open: await meaningModel(this, context),
            note: (line) => context.renderer.warn(line),
          })
          return { search, ...found }
        })
        const { search, ranked, meaning } = answer
        const wordsOnly = wordsOnlyNote(context, meaning)
        if (wordsOnly) context.renderer.warn(wordsOnly)
        const items = ranked.slice(offset, offset + limit).map((one, index) => ({
          rank: offset + index + 1,
          link: one.chat.username ? `https://t.me/${one.chat.username}/${one.post.postId}` : null,
          chat: one.chat.username ? `@${one.chat.username}` : one.chat.telegramId,
          chat_title: one.chat.title,
          chat_kind: one.chat.kind,
          post_id: one.post.postId,
          posted_at: one.post.postedAt,
          text: one.post.text,
          views: one.post.views,
          matched: one.matched,
          why: one.why,
          score: one.score,
          copies: one.copies,
          copy_chats: one.copyChats,
          similarity: one.similarity,
        }))
        if (search?.quota)
          context.renderer.warn(
            `Telegram's post search: ${search.quota.remains} of ${search.quota.totalDaily} free searches left today` +
              `${search.searched && !search.quotaAfterSearch ? " (as counted before this search)" : ""}` +
              `${search.searched ? `, ${search.found} posts found, ${search.distinct} different texts` : ""}` +
              `${search.pages > 1 ? ` in ${search.pages} pages` : ""}` +
              `${search.starsPaid > 0 ? `; this search cost ${search.starsPaid} Stars` : ""}`,
          )
        if (search?.pagesStopped) context.renderer.warn(`later pages not read: ${search.pagesStopped}`)
        if (options.online && page > 1)
          context.renderer.warn("--online asks Telegram on page 1 only; this page ranks the kept posts")
        if (search?.skipped) context.renderer.warn(search.skipped)
        if (search?.stopped) context.renderer.warn(stoppedNote(search.stopped))
        const why = search?.skipped ?? (search?.stopped ? stoppedNote(search.stopped) : undefined)
        const missing = [
          ...(why ? [{ field: "items", why }] : []),
          ...(wordsOnly ? [{ field: "similarity", why: wordsOnly }] : []),
        ]
        renderAnswer(
          this,
          context,
          pagedList("discover messages", context.settings, {
            items,
            hasMore: ranked.length > offset + limit,
            args: { topic, also: options.also },
            ...(missing.length > 0 ? { missing } : {}),
          }),
          () =>
            items.length === 0
              ? ""
              : `${items
                  .map(
                    (item) =>
                      `${String(item.rank).padStart(3)}. ${item.link ?? item.chat ?? ""}  ` +
                      `${item.posted_at?.slice(0, 10) ?? ""}  ${item.chat_title ?? ""}` +
                      `${item.copies > 1 ? `  (${item.copies} copies in ${item.copy_chats} chats)` : ""}\n` +
                      `     ${(item.text.split("\n")[0] ?? "").slice(0, 160)}`,
                  )
                  .join("\n")}\n`,
        )
        if (items.length === 0 && context.format === "pretty")
          context.renderer.note(
            "no kept post matches — `discover chats` keeps the posts of the channels it previews; --online asks Telegram",
          )
      }),
    { limitMs: DISCOVER_LIMIT_MS },
  )

/** `discover` — public chats this account is not in. Joining or reading one stays with `chats join` and `messages`. */
export const discoverCommand = (): Command => {
  const discover = annotate(new Command("discover"), {}).description(
    "find public chats this account is not in, and their posts; joins nothing",
  )
  chatsSubcommand(discover)
  messagesSubcommand(discover)
  return discover
}
