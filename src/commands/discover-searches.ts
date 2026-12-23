import { CliError } from "@wirecat/cli-base"
import { annotate } from "@wirecat/cli-base/commands"
import { environmentOf, FETCH, LOCAL_READ, LOCAL_WRITE, renderAnswer, runsLong } from "@wirecat/cli-core"
import { type Command, InvalidArgumentError } from "commander"
import type { PostEmbedder } from "../discover/meaning.js"
import type { RankedPost } from "../discover/rank.js"
import type { PostSearchReport } from "../discover/run.js"
import type { SavedSearch } from "../discover/searches.js"
import { type CommandContext, type Environment, forCommand } from "./context.js"
import { DISCOVER_LIMIT_MS, listOf, stoppedNote, wholeNumber, withDiscovery } from "./discover.js"

const AGO = /^(\d+)(h|d)$/
const AGO_MS: Record<string, number> = { h: 3_600_000, d: 86_400_000 }

/** `--since-time` as a moment: ISO 8601, or `36h`, `7d` ago. */
const sinceOf = (value: string, now: number): number => {
  const [, amount, unit] = AGO.exec(value.trim()) ?? []
  const time = amount && unit ? now - Number(amount) * (AGO_MS[unit] ?? 0) : Date.parse(value)
  if (Number.isNaN(time) || (!(amount && unit) && !/^\d{4}-\d{2}-\d{2}/.test(value.trim())))
    throw new InvalidArgumentError(`takes an ISO 8601 time or 36h, 7d ago — not "${value}"`)
  return time
}

const searchItem = (search: SavedSearch) => ({
  name: search.name,
  topic: search.topic,
  also: search.also,
  created_at: search.createdAt,
  searched_at: search.searchedAt,
  ran_at: search.ranAt,
})

/** Up to 64 letters a–z, digits and hyphens, not only digits: the rule `tg searches create` has. */
const NAME = /^(?!\d+$)[a-z0-9][a-z0-9-]{0,63}$/

const nameArgument = (value: string): string => {
  if (!NAME.test(value)) throw new InvalidArgumentError("up to 64 letters a–z, digits and hyphens, not only digits")
  return value
}

const openSearches = async (tools: Parameters<Parameters<typeof withDiscovery>[3]>[0]) => {
  const { SavedSearches } = await import("../discover/searches.js")
  return SavedSearches.open(tools.db, tools.account)
}

/** Every row at once: a list nobody pages, as the saved searches and one run's finds are. */
const whole = (count: number) => ({ mode: "page" as const, limit: Math.max(1, count), has_more: false })

const line = (item: ReturnType<typeof searchItem>) =>
  `${item.name}  ${item.topic}${item.also.length ? `  (also: ${item.also.join(", ")})` : ""}\n`

const savedList = (context: CommandContext, command: Command, items: ReturnType<typeof searchItem>[]) =>
  renderAnswer(command, context, { items, page: whole(items.length) }, () => items.map(line).join(""))

const savedOne = (context: CommandContext, command: Command, item: ReturnType<typeof searchItem>) =>
  renderAnswer(command, context, { item }, () => line(item))

const createSubcommand = (searches: Command) =>
  annotate(searches.command("create"), {
    output: { entity: "saved_discover_search" },
    effects: LOCAL_WRITE,
    examples: [`tg personal discover searches create need-designer "ищу дизайнера" --also "need a designer"`],
  })
    .summary("save a discover topic under a name, without running it")
    .description("save a discover topic under a name without running it; discover searches run runs it")
    .argument("<name>", "up to 64 letters a–z, digits and hyphens, not only digits", nameArgument)
    .argument("<topic>", "words a post would contain, as for discover messages")
    .option("--also <words>", "more words for the same topic, comma-separated; searched in the kept posts only")
    .option("--replace", "overwrite a saved search of the same name: its topic and its --also words")
    .action(async function (this: Command, name: string, topic: string) {
      const context = forCommand(this)
      const options = this.opts<{ also?: string; replace?: boolean }>()
      if (topic.trim().length === 0) throw new CliError("validation_error", "the topic has no words")
      const saved = await withDiscovery(this, context, false, async (tools) => {
        const searches = await openSearches(tools)
        return searches.save(name, topic.trim(), listOf(options.also), options.replace === true)
      })
      if (!saved)
        throw new CliError("conflict", `a discover search named "${name}" is saved already; --replace overwrites it`)
      savedOne(context, this, searchItem(saved))
    })

const listSubcommand = (searches: Command) =>
  annotate(searches.command("list"), {
    output: { entity: "saved_discover_search" },
    effects: LOCAL_READ,
    // A handful of rows: no field filters them yet, as `searches list` has none.
    query: { entity: "saved_discover_search", backend: "native", fields: [] },
    examples: ["tg personal discover searches list"],
  })
    .description("the saved discover searches, by name, with when each last ran and asked Telegram")
    .argument("[query...]", "field:value terms; this list filters by none yet")
    .action(async function (this: Command, words: string[]) {
      if (words.length > 0) throw new CliError("validation_error", "discover searches list filters by no field yet")
      const context = forCommand(this)
      const items = await withDiscovery(this, context, false, async (tools) =>
        (await openSearches(tools)).list().map(searchItem),
      )
      savedList(context, this, items)
      if (items.length === 0 && context.format === "pretty")
        context.renderer.note("none saved — `discover searches create <name> <topic>` saves one")
    })

const deleteSubcommand = (searches: Command) =>
  annotate(searches.command("delete"), {
    output: { entity: "saved_discover_search" },
    effects: LOCAL_WRITE,
    examples: ["tg personal discover searches delete need-designer"],
  })
    .description("delete a saved discover search; the posts it reported stay reported")
    .argument("<name>", "a saved discover search's name")
    .action(async function (this: Command, name: string) {
      const context = forCommand(this)
      const gone = await withDiscovery(this, context, false, async (tools) => {
        const searches = await openSearches(tools)
        const found = searches.get(name)
        if (found) searches.delete(name)
        return found
      })
      if (!gone)
        throw new CliError("not_found", `no discover search named "${name}" — discover searches list shows them`)
      savedOne(context, this, searchItem(gone))
    })

interface Found {
  search: string
  searches: string[]
  isNew: boolean
  post: RankedPost
}

const runSubcommand = (searches: Command) =>
  runsLong(
    annotate(searches.command("run"), {
      output: { entity: "discovered_post" },
      effects: FETCH,
      examples: [
        "tg personal discover searches run --new",
        "tg personal discover searches run --new --online --max-searches 5",
        "tg personal discover searches run need-designer --since-time 3d",
      ],
    })
      .summary("run the saved discover searches, or one; --new lists each post once")
      .description(
        "run the saved discover searches, or the one named, as discover messages runs a topic: the kept posts ranked " +
          "by words and, with the e5-small model, by meaning. Only posts since --since-time (7 days by default) and " +
          "at most --limit a search are listed; a post two searches find is listed once. --new lists only posts no " +
          "earlier --new run listed, the same text reposted elsewhere included, and records the ones it lists: for a " +
          "scheduled run. --online also asks Telegram's post search, free searches only and never Stars, for at most " +
          "--max-searches searches a run, those asked longest ago first, so a small daily quota rotates through them; " +
          "it stops asking at the first search the quota does not cover. Joins and sends nothing",
      )
      .argument("[name]", "one saved search; all of them when left out")
      .option("--new", "only what is new since this command last ran with --new, each once; for scheduled runs")
      .option("--online", "also ask Telegram's post search, free searches only")
      .option(
        "--max-searches <n>",
        "with --online: at most this many of Telegram's post searches this run",
        wholeNumber(1, 20),
        5,
      )
      .option(
        "--max-pages <pages>",
        "with --online: at most this many pages of 50 posts a search; each page is one call",
        wholeNumber(1, 3),
        1,
      )
      .option("--since-time <time>", "only posts since this ISO 8601 time, or 36h, 7d ago", "7d")
      .option("--limit <n>", "at most this many posts from each saved search", wholeNumber(1, 100), 10)
      .action(async function (this: Command, name: string | undefined) {
        const context = forCommand(this)
        const options = this.opts<{
          new?: boolean
          online?: boolean
          maxSearches: number
          maxPages: number
          sinceTime: string
          limit: number
        }>()
        if (options.online && context.settings.offline)
          throw new CliError("validation_error", "--online asks Telegram; it cannot run with --offline")
        const now = new Date()
        const since = sinceOf(options.sinceTime, now.getTime())
        const unknown = () =>
          new CliError("not_found", `no discover search named "${name}" — discover searches list shows them`)
        // Checked before connecting: a mistyped name or an empty list must not open a Telegram connection for nothing.
        const saving = await withDiscovery(this, context, false, async (tools) => {
          const saved = await openSearches(tools)
          return name === undefined ? saved.list().length : saved.get(name) ? 1 : 0
        })
        if (saving === 0 && name !== undefined) throw unknown()
        const live = options.online === true && saving > 0
        const answer = await withDiscovery(this, context, live, async (tools) => {
          const saved = await openSearches(tools)
          const chosen = name === undefined ? saved.inSearchOrder() : [saved.get(name)]
          if (chosen.some((one) => one === undefined)) throw unknown()
          const [
            { searchPostsLive, discoverPosts },
            { membershipOf },
            { termsOf, textKey },
            { MEANING_MODEL },
            { chatKeyOf, SAME_TEXT_MIN },
          ] = await Promise.all([
            import("../discover/run.js"),
            import("../discover/own-chats.js"),
            import("../discover/rank.js"),
            import("../discover/meaning.js"),
            import("../discover/searches.js"),
          ])
          const membership = tools.store
            ? membershipOf(tools.store, tools.account)
            : { usernames: new Set<string>(), telegramIds: new Set<string>() }
          // One model for every search of the run: opening e5 again for each would cost seconds a search.
          let shared: Promise<PostEmbedder> | undefined
          const openModel =
            environmentOf<Environment>(this).postEmbedder ??
            (async () => {
              const { openMeetingEmbedder } = await import("@wirecat/cli-core")
              return openMeetingEmbedder(MEANING_MODEL, { env: context.env })
            })
          const open = async (): Promise<PostEmbedder> => {
            shared ??= openModel()
            const embedder = await shared
            return { key: embedder.key, embed: (texts, kind) => embedder.embed(texts, kind), close: async () => {} }
          }
          const reports: { search: string; report: PostSearchReport }[] = []
          let asked = 0
          let stopAsking: string | undefined
          let quotaGone = false
          const found = new Map<string, Found>()
          const sameText = new Map<string, Found>()
          const notes = new Set<string>()
          if (live && !tools.telegram && chosen.length > 0)
            stopAsking = "Telegram asked this account to wait; only the kept posts were ranked"
          try {
            for (const search of chosen as SavedSearch[]) {
              const due = tools.telegram !== undefined && asked < options.maxSearches && !stopAsking
              // Said only when a search was still due to ask: a run that used the last free search finished its plan.
              if (due && quotaGone) stopAsking = "today's free post searches are used up"
              else if (due && tools.telegram) {
                const report = await searchPostsLive(
                  tools.db,
                  tools.account,
                  { telegram: tools.telegram, budget: tools.budget },
                  { query: search.topic, limit: 50, pages: options.maxPages },
                  membership,
                )
                reports.push({ search: search.name, report })
                if (report.searched) {
                  asked++
                  saved.markSearched(search.name)
                }
                if (report.skipped) stopAsking = report.skipped
                else if (report.stopped) stopAsking = stoppedNote(report.stopped)
                else if (report.quota && report.quotaAfterSearch && report.quota.remains === 0) quotaGone = true
                // A later page that failed costs that search's later pages, not the other searches.
                if (report.pagesStopped) notes.add(`${search.name}: later pages not read: ${report.pagesStopped}`)
              }
              const ranked = await discoverPosts(tools.db, termsOf(search.topic, search.also), now, {
                open,
                note: (line) => notes.add(line),
              })
              if (ranked.meaning && "unavailable" in ranked.meaning)
                notes.add(
                  `ranked by words only: ${ranked.meaning.model} could not rank by meaning (${ranked.meaning.unavailable})`,
                )
              saved.markRan(search.name)
              let listed = 0
              for (const post of ranked.ranked) {
                if (listed >= options.limit) break
                const posted = post.post.postedAt === null ? Number.NaN : Date.parse(post.post.postedAt)
                if (!(posted >= since)) continue
                const key = `${chatKeyOf(post)}/${post.post.postId}`
                const text = textKey(post.post.text)
                // Two searches may keep different copies of one reposted text: the run lists it once.
                const before = found.get(key) ?? (text.length >= SAME_TEXT_MIN ? sameText.get(text) : undefined)
                if (before) {
                  if (!before.searches.includes(search.name)) before.searches.push(search.name)
                  continue
                }
                const isNew = !saved.reported(post)
                if (options.new && !isNew) continue
                const one = { search: search.name, searches: [search.name], isNew, post }
                found.set(key, one)
                if (text.length >= SAME_TEXT_MIN) sameText.set(text, one)
                listed++
              }
            }
          } finally {
            if (shared) await (await shared.catch(() => undefined))?.close().catch(() => {})
          }
          return { found: [...found.values()], reports, stopAsking, notes: [...notes], searched: chosen.length }
        })
        for (const line of answer.notes) context.renderer.warn(line)
        for (const { search, report } of answer.reports)
          if (report.searched)
            context.renderer.warn(
              `${search}: Telegram's post search found ${report.found} posts, ${report.distinct} different texts` +
                (report.quota
                  ? `; ${report.quota.remains} of ${report.quota.totalDaily} free searches left today`
                  : ""),
            )
        if (answer.stopAsking) context.renderer.warn(`stopped asking Telegram: ${answer.stopAsking}`)
        const items = answer.found.map((one, index) => ({
          rank: index + 1,
          search: one.search,
          searches: one.searches,
          new: one.isNew,
          link: one.post.chat.username ? `https://t.me/${one.post.chat.username}/${one.post.post.postId}` : null,
          chat: one.post.chat.username ? `@${one.post.chat.username}` : one.post.chat.telegramId,
          chat_title: one.post.chat.title,
          chat_kind: one.post.chat.kind,
          post_id: one.post.post.postId,
          posted_at: one.post.post.postedAt,
          text: one.post.post.text,
          views: one.post.post.views,
          matched: one.post.matched,
          why: one.post.why,
          score: one.post.score,
          copies: one.post.copies,
          copy_chats: one.post.copyChats,
          similarity: one.post.similarity,
        }))
        const missing = answer.stopAsking
          ? [{ field: "items", why: `stopped asking Telegram: ${answer.stopAsking}` }]
          : []
        renderAnswer(
          this,
          context,
          {
            items,
            page: whole(items.length),
            ...(missing.length > 0 ? { missing } : {}),
          },
          () =>
            items
              .map(
                (item) =>
                  `${String(item.rank).padStart(3)}. ${item.link ?? item.chat ?? ""}  ${item.posted_at?.slice(0, 10) ?? ""}` +
                  `  [${item.searches.join(", ")}]${item.new ? "  new" : ""}  ${item.chat_title ?? ""}\n` +
                  `     ${(item.text.split("\n")[0] ?? "").slice(0, 160)}\n`,
              )
              .join(""),
        )
        // Only once printed: a post marked as listed is never listed again, so a failed print would lose it.
        if (options.new && answer.found.length > 0)
          await withDiscovery(this, context, false, async (tools) => (await openSearches(tools)).report(answer.found))
        if (answer.searched === 0 && context.format === "pretty")
          context.renderer.note("no discover searches saved — `discover searches create <name> <topic>` saves one")
        else if (items.length === 0 && context.format === "pretty")
          context.renderer.note(options.new ? "nothing new since the last --new run" : "no kept post matches")
      }),
    { limitMs: DISCOVER_LIMIT_MS },
  )

/**
 * `discover searches` — topics the owner asks about every day, each post reported once with `run --new`. Added from
 * here rather than from `discoverCommand`, which this module reads its tools from.
 */
export const withSavedSearches = (discover: Command): Command => {
  const searches = annotate(discover.command("searches"), {})
    .summary("saved discover topics, run together for a daily list of new posts")
    .description("saved discover topics, run together; run --new reports each post once, for a daily lead list")
  createSubcommand(searches)
  listSubcommand(searches)
  deleteSubcommand(searches)
  runSubcommand(searches)
  return discover
}
