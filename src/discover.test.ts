import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { CliError, captureStreams, memoryKeyring } from "@wirecat/cli-base"
import { type CacheDatabase, DEFAULT_PACE, openCache, Pacer, pacePathFor } from "@wirecat/cli-core"
import { describe, expect, it } from "vitest"
import { TG } from "./app.js"
import type { OpenPostEmbedder } from "./discover/meaning.js"
import type { DiscoveryTelegram, PublicChat } from "./discover/port.js"
import { run } from "./program.js"
import { chat, message, scripted } from "./testing/scripted.js"
import { channelPreview, missingPage, pageCard } from "./testing/tme-pages.js"

const OWNER = "1"

// Every chat, name and text below is invented.
const owned = [
  message("1", { text: "Ищу дизайнера для лендинга, пишите в https://t.me/design_jobs_vlc" }),
  message("2", { text: "общий чат t.me/+AbCdEfGh12345 для всех" }),
  message("3", {
    text: "новости недели",
    forwardedFrom: {
      id: "9",
      senderId: "-1001009990001",
      senderName: "Design Digest",
      timestamp: null,
      text: "",
      attachments: [],
      outgoing: null,
    },
  }),
  message("4", { text: "@design_jobs_vlc там много заказов" }),
  message("5", { text: "@some_person_x привет" }),
  message("6", { text: "Сдаю квартиру, ищу дизайнера для ремонта\nзвоните\nпо всем вопросам @flat_agent_synth" }),
]

const group = (telegramId: string, username: string, title: string, members: number, joined = false): PublicChat => ({
  telegramId,
  username,
  kind: "group",
  title,
  members,
  joined,
})
const channel = (telegramId: string, username: string, title: string, members: number): PublicChat => ({
  telegramId,
  username,
  kind: "channel",
  title,
  members,
  joined: false,
})

const UX_GROUP = group("-1001005550001", "ux_designers_es", "Дизайнеры Испании", 1200)
const FEED = channel("-1001005550002", "designer_feed", "Designer Feed", 5000)
const UI_DAILY = channel("-1001005550003", "ui_daily", "UI daily", 800)
const FEED_CHAT = group("-1001005550004", "designer_feed_chat", "Designer Feed chat", 300)
const JOINED = group(chat.id, "valencia_expats", "Valencia expats дизайнер", 5000, true)

interface Calls {
  [name: string]: number
}

const fakeTelegram = (calls: Calls, overrides: Partial<DiscoveryTelegram> = {}): DiscoveryTelegram => {
  const counted =
    <A extends unknown[], R>(name: string, work: (...args: A) => Promise<R>) =>
    (...args: A) => {
      calls[name] = (calls[name] ?? 0) + 1
      return work(...args)
    }
  const base: DiscoveryTelegram = {
    searchPublic: async (query) => (query === "дизайнер" ? [UX_GROUP, JOINED] : query === "designer" ? [FEED] : []),
    resolveUsername: async (username) =>
      username === "design_jobs_vlc" ? group("-1001005550009", username, "Design jobs VLC", 900) : undefined,
    recommendations: async (id) => (id === FEED.telegramId ? [UI_DAILY] : []),
    fullChannel: async (id) => (id === FEED.telegramId ? { about: "Новости для дизайнеров", linked: FEED_CHAT } : {}),
    messageText: async () => undefined,
    postSearchQuota: async () => ({ free: true, totalDaily: 10, remains: 9, stars: 0 }),
    searchPosts: async () => ({ posts: [] }),
  }
  const merged = { ...base, ...overrides }
  return Object.fromEntries(
    Object.entries(merged).map(([name, work]) => [
      name,
      counted(name, work as (...args: unknown[]) => Promise<unknown>),
    ]),
  ) as unknown as DiscoveryTelegram
}

const PAGES: Record<string, string> = {
  designer_feed: channelPreview({
    username: "designer_feed",
    title: "Designer Feed",
    description: "Вакансии и заказы для дизайнеров. Чат: t.me/designer_feed_chat",
    subscribers: "5.1K",
    channelId: 1005550002,
    posts: [
      {
        id: 101,
        html: 'Ищу дизайнера на проект, детали у <a href="https://t.me/freelance_es">@freelance_es</a>',
        at: "2026-12-10T10:00:00+00:00",
      },
      { id: 102, html: "Подборка шрифтов<br/>недели", at: "2026-12-11T10:00:00+00:00", forwardedFrom: "ui_daily" },
    ],
  }),
  design_jobs_vlc: pageCard({
    title: "Design jobs VLC",
    extra: "912 members, 30 online",
    description: "Работа для дизайнеров в Валенсии",
  }),
  ux_designers_es: pageCard({ title: "Дизайнеры Испании", extra: "1 204 members, 50 online" }),
}

/** No test loads a real model: by default the meaning model is missing, as on a computer that never downloaded it. */
const noModel: OpenPostEmbedder = async () => {
  throw new CliError("configuration_error", "The explicit local embedding model is not installed")
}

const setUp = (postEmbedder: OpenPostEmbedder = noModel) => {
  const root = mkdtempSync(join(tmpdir(), "tg-discover-"))
  const env = {
    ...process.env,
    MESSAGING_STORE: join(root, "store", "messages.db"),
    WCTG_CONFIG_DIR: join(root, "config"),
    WCTG_STATE_DIR: join(root, "state"),
    WCTG_API_ID: "1",
    WCTG_API_HASH: "h",
    WCTG_REQUESTS_PER_MINUTE: "0",
  }
  const calls: Calls = {}
  const fetched: string[] = []
  const slept: number[] = []
  const webStatus: Record<string, number> = {}
  const webFetch = async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    fetched.push(url)
    const name = url.replace("https://t.me/s/", "")
    const page = PAGES[name]
    return new Response(page ?? missingPage, {
      status: webStatus[name] ?? 200,
      headers: { "content-type": "text/html" },
    })
  }
  const tg = async (
    argv: string[],
    telegram: DiscoveryTelegram = fakeTelegram(calls),
    extra: Partial<Parameters<typeof run>[1]> = {},
  ) => {
    const streams = captureStreams()
    const code = await run(argv, {
      postEmbedder,
      ...extra,
      streams,
      tty: false,
      keyring: memoryKeyring(),
      env,
      webFetch,
      sleep: async (ms) => {
        slept.push(ms)
      },
      adapter: () =>
        scripted({
          self: () => OWNER,
          history: async () => ({ items: owned, hasMore: false }),
          discovery: () => telegram,
        }),
    })
    return { code, stdout: streams.stdout.join(""), stderr: streams.stderr.join("") }
  }
  const answer = async (argv: string[], telegram?: DiscoveryTelegram) => {
    const result = await tg([...argv, "--json"], telegram)
    expect(result.code, result.stderr).toBe(0)
    return { ...JSON.parse(result.stdout), stderr: result.stderr }
  }
  const sync = async () => expect((await tg(["default", "messages", "list", chat.id, "--json"])).code).toBe(0)
  return { root, env, calls, fetched, slept, webStatus, tg, answer, sync }
}

const tables = async (path: string) => {
  const database: CacheDatabase = await openCache(path)
  try {
    return database
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger') ORDER BY name")
      .all()
      .map((row) => String(row.name))
  } finally {
    database.close()
  }
}

describe("tg <profile> discover chats", () => {
  it("ranks public chats from the owner's chats, Telegram's search, previews and recommendations", async () => {
    const { env, calls, fetched, slept, answer, sync } = setUp()
    await sync()
    const before = await tables(env.MESSAGING_STORE)
    const found = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer"])
    const names = found.items.map((item: { username: string | null }) => item.username)

    expect(names).toEqual(expect.arrayContaining(["ux_designers_es", "designer_feed", "design_jobs_vlc", "ui_daily"]))
    expect(names).not.toContain("valencia_expats")
    expect(names).not.toContain("some_person_x")
    expect(names).not.toContain("flat_agent_synth")
    const named = found.items.find((item: { username: string }) => item.username === "freelance_es")
    expect(named).toMatchObject({ title: null, sources: ["mentioned_on_preview"], maybe_person: true })
    expect(named.why.join("; ")).toMatch(/linked from @designer_feed.*often a person or a bot/)
    expect(found.items.at(-1).maybe_person).toBe(true)
    const feed = found.items.find((item: { username: string }) => item.username === "designer_feed")
    expect(feed).toMatchObject({
      kind: "channel",
      link: "https://t.me/designer_feed",
      telegram_id: "-1001005550002",
      read: "tg default messages sync --last 100 @designer_feed",
      join: "tg default chats join https://t.me/designer_feed",
    })
    expect(feed.sources).toEqual(expect.arrayContaining(["contacts_search", "web_preview"]))
    expect(feed.why.join(" ")).toContain('"designer"')
    const jobs = found.items.find((item: { username: string }) => item.username === "design_jobs_vlc")
    expect(jobs.kind).toBe("group")
    expect(jobs.members).toBe(900)
    expect(jobs.why.join(" ")).toContain("named in 1 of your chats, 1 time next to the topic")
    const daily = found.items.find((item: { username: string }) => item.username === "ui_daily")
    expect(daily.why.join(" ")).toMatch(/recommended next to @designer_feed|forwarded by|linked/)
    expect(found.items.find((item: { username: string }) => item.username === "designer_feed_chat")).toBeDefined()

    expect(calls.searchPublic).toBe(2)
    expect(calls.recommendations).toBeGreaterThanOrEqual(1)
    expect(fetched.every((url) => url.startsWith("https://t.me/s/"))).toBe(true)
    expect(slept.length).toBeGreaterThan(0)
    expect(found.stderr).toMatch(/calls? to Telegram/)

    const discovery = join(dirname(env.MESSAGING_STORE), "discovery.db")
    expect(existsSync(discovery)).toBe(true)
    expect(await tables(env.MESSAGING_STORE)).toEqual(before)
    const kept = await openCache(discovery)
    try {
      const texts = kept
        .prepare("SELECT text FROM posts")
        .all()
        .map((row) => String(row.text))
      expect(texts.join("\n")).toContain("Ищу дизайнера на проект")
      const everything = ["chats", "observations", "edges", "posts"]
        .flatMap((table) => kept.prepare(`SELECT * FROM ${table}`).all())
        .map((row) => JSON.stringify(row))
        .join("\n")
      for (const owners of ["для лендинга", "там много заказов", "привет", "AbCdEfGh12345", "новости недели"])
        expect(everything).not.toContain(owners)
      expect(JSON.stringify(found)).not.toContain("AbCdEfGh12345")
    } finally {
      kept.close()
    }
  })

  it("reads a group's pinned rules without joining it, and says whether a stranger may post there", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const asked: [string, number][] = []
    const telegram = fakeTelegram(calls, {
      fullChannel: async (id) =>
        id === UX_GROUP.telegramId
          ? { about: "Дизайнеры в Испании", pinnedId: 7 }
          : id === FEED.telegramId
            ? { about: "Новости для дизайнеров", pinnedId: 3, linked: FEED_CHAT }
            : {},
      messageText: async (id, messageId) => {
        asked.push([id, messageId])
        return "Правила чата: без спама. Реклама только через админа @ux_admin.\nЗа флуд мут."
      },
    })
    const found = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer"], telegram)
    // Only the group's pinned message is read: a channel takes no posts from strangers anyway.
    expect(asked).toEqual([[UX_GROUP.telegramId, 7]])
    const ux = found.items.find((item: { username: string }) => item.username === "ux_designers_es")
    expect(ux).toMatchObject({ posting: "restricted" })
    expect(ux.posting_rule).toBe("«Реклама только через админа» in the pinned message")
    const feed = found.items.find((item: { username: string }) => item.username === "designer_feed")
    expect(feed).toMatchObject({ posting: "restricted", posting_rule: "a channel: only its admins post" })
    const jobs = found.items.find((item: { username: string }) => item.username === "design_jobs_vlc")
    expect(jobs).toMatchObject({ posting: "unknown", posting_rule: null })
    expect(found.missing).toEqual([
      { field: "similarity", why: expect.stringMatching(/^ranked by words only: e5-small/) },
    ])
    expect(found.items.every((item: { similarity: unknown }) => item.similarity === null)).toBe(true)
  })

  it("a pinned message it may not read leaves the rules unknown and the group listed", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const telegram = fakeTelegram(calls, {
      fullChannel: async (id) => (id === UX_GROUP.telegramId ? { about: "Дизайнеры в Испании", pinnedId: 7 } : {}),
      messageText: async () => {
        throw new CliError("not_found", "the message is gone")
      },
    })
    const found = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer"], telegram)
    expect(calls.messageText).toBe(1)
    const ux = found.items.find((item: { username: string }) => item.username === "ux_designers_es")
    expect(ux).toMatchObject({ description: "Дизайнеры в Испании", posting: "unknown", posting_rule: null })
    expect(found.stderr).not.toMatch(/skipped @ux_designers_es/)
  })

  it("ranks chats by meaning too when the model opens, and embeds each chat once", async () => {
    // A stand-in model: what speaks of design is near, everything else far.
    const near: OpenPostEmbedder = async () => ({
      key: "fake:1",
      embed: async (texts, kind) =>
        texts.map((text) =>
          kind === "query" || /дизайн|design|ui/i.test(text) ? new Float32Array([1, 0]) : new Float32Array([0, 1]),
        ),
      close: async () => {},
    })
    const { answer, sync } = setUp(near)
    await sync()
    const words = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer"])
    expect(words.missing).toBeUndefined()
    expect(words.stderr).toMatch(/embedding what \d+ chats? (is|are) about with e5-small/)
    const daily = words.items.find((item: { username: string }) => item.username === "ui_daily")
    expect(daily.similarity).toBe(1)
    expect(daily.why.at(-1)).toBe("near in meaning to the topic: 1.00")
    const again = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer", "--offline"])
    expect(again.stderr).not.toMatch(/embedding what/)
    expect(again.items.map((item: { username: string }) => item.username)).toEqual(
      words.items.map((item: { username: string }) => item.username),
    )
    expect(again.items.at(-1).maybe_person).toBe(true)
  })

  it("--offline asks nobody and ranks what is kept", async () => {
    const { calls, fetched, answer, sync, tg } = setUp()
    await sync()
    await answer(["default", "discover", "chats", "designer"])
    const askedBefore = { ...calls }
    const fetchedBefore = fetched.length
    const refusing = fakeTelegram(calls, {
      searchPublic: async () => {
        throw new Error("an offline run asked Telegram")
      },
    })
    const found = await answer(["default", "discover", "chats", "designer", "--offline"], refusing)
    expect(calls).toEqual(askedBefore)
    expect(fetched.length).toBe(fetchedBefore)
    expect(found.items.map((item: { username: string }) => item.username)).toContain("designer_feed")
    expect((await tg(["default", "discover", "chats", "designer", "--offline"], refusing)).code).toBe(0)
  })

  it("stops on a long FLOOD_WAIT, keeps it, and the next run asks nothing until it ends", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const flooding = fakeTelegram(calls, {
      searchPublic: async () => {
        throw new CliError("rate_limited", "Telegram asks to wait 120 s", { retry_after_ms: 120_000 })
      },
    })
    const first = await answer(["default", "discover", "chats", "дизайнер", "--max-pages", "0"], flooding)
    expect(first.missing?.[0]?.why).toMatch(/wait 120 s.*resume at/)
    expect(calls.searchPublic).toBe(1)
    const second = await answer(["default", "discover", "chats", "дизайнер", "--max-pages", "0"], flooding)
    expect(calls.searchPublic).toBe(1)
    expect(second.stderr).toMatch(/wait until/)
    expect(second.items.map((item: { username: string }) => item.username)).toContain("design_jobs_vlc")
  })

  it("**asks nothing while Telegram's wait holds the profile**, whichever command met it", async () => {
    const { calls, env, answer, sync } = setUp()
    await sync()
    env.WCTG_REQUESTS_PER_MINUTE = "60"
    await new Pacer(pacePathFor(TG, "default", env), DEFAULT_PACE).holdFor(3_600_000)

    const found = await answer(["default", "discover", "chats", "дизайнер", "--max-pages", "0"])
    expect(calls).toEqual({})
    expect(found.missing?.[0]?.why).toMatch(/has to wait \d+ s more/)
  })

  it("**holds the profile's other commands after a long wait of its own**", async () => {
    const { calls, env, tg, answer, sync } = setUp()
    await sync()
    env.WCTG_REQUESTS_PER_MINUTE = "60"
    const flooding = fakeTelegram(calls, {
      searchPublic: async () => {
        throw new CliError("rate_limited", "Telegram asks to wait 3600 s", { retry_after_ms: 3_600_000 })
      },
    })
    await answer(["default", "discover", "chats", "дизайнер", "--max-pages", "0"], flooding)

    expect((await tg(["default", "chats", "list", "--json"])).code).toBe(8)
  })

  it("sits out a short wait once, then goes on", async () => {
    const { calls, slept, answer, sync } = setUp()
    await sync()
    let first = true
    const shortWait = fakeTelegram(calls, {
      searchPublic: async () => {
        if (first) {
          first = false
          throw new CliError("rate_limited", "Telegram asks to wait 20 s", { retry_after_ms: 20_000 })
        }
        return [FEED]
      },
    })
    const found = await answer(
      ["default", "discover", "chats", "designer", "--max-pages", "0", "--max-chats", "0"],
      shortWait,
    )
    expect(slept).toContain(20_000)
    // Nothing is missing from the items: only the meaning half, as no test loads a model.
    expect(found.missing.map((one: { field: string }) => one.field)).toEqual(["similarity"])
    expect(found.items.map((item: { username: string }) => item.username)).toContain("designer_feed")
  })

  it("paces calls and stops at the daily cap the profile's settings give", async () => {
    const { calls, slept, tg, answer, sync } = setUp()
    await sync()
    expect((await tg(["default", "config", "set", "discover_daily_cap", "1"])).code).toBe(0)
    expect((await tg(["default", "config", "set", "discover_pace", "10"])).code).toBe(0)
    const found = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer", "--max-pages", "0"])
    expect(calls.searchPublic).toBe(1)
    expect(found.missing?.[0]?.why).toMatch(/daily cap/)
    expect(Math.max(...slept)).toBeLessThanOrEqual(12_500)
  })

  it("pages through what is kept without asking again", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const first = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer", "--limit", "2"])
    expect(first.page.has_more).toBe(true)
    const asked = { ...calls }
    const second = await answer([
      "default",
      "discover",
      "chats",
      "дизайнер",
      "--also",
      "designer",
      "--limit",
      "2",
      "--page",
      "2",
    ])
    expect(calls).toEqual(asked)
    expect(second.items[0].rank).toBe(3)
    const all = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer", "--all"])
    expect(all.items.length).toBeGreaterThan(2)
  })

  it("a t.me error skips one preview, a refusal stops previews only, and Telegram's steps go on", async () => {
    const { calls, webStatus, answer, sync, env } = setUp()
    await sync()
    webStatus.designer_feed = 503
    const skipped = await answer(["default", "discover", "chats", "designer", "--max-chats", "0"])
    expect(skipped.stderr).toMatch(/preview of @designer_feed skipped: t\.me answered HTTP 503/)
    expect(skipped.items.map((item: { username: string }) => item.username)).toContain("designer_feed")
    const kept = await openCache(join(dirname(env.MESSAGING_STORE), "discovery.db"))
    try {
      expect(kept.prepare("SELECT status FROM chats WHERE username = 'designer_feed'").get()?.status).toBe("candidate")
    } finally {
      kept.close()
    }

    webStatus.ux_designers_es = 429
    const before = calls.recommendations ?? 0
    const refused = await answer(["default", "discover", "chats", "дизайнер", "--also", "designer"])
    expect(refused.missing.map((one: { why: string }) => one.why).join(" ")).toMatch(/previews stopped: t\.me asked/)
    expect(calls.recommendations ?? 0).toBeGreaterThan(before)
  })

  it("an unknown name is asked once, not on every run", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const unknown = fakeTelegram(calls, {
      resolveUsername: async () => {
        throw new CliError("not_found", "no such username")
      },
    })
    const words = ["default", "discover", "chats", "дизайнер", "--max-pages", "0"]
    await answer(words, unknown)
    const asked = calls.resolveUsername ?? 0
    expect(asked).toBeGreaterThan(0)
    await answer(words, unknown)
    expect(calls.resolveUsername).toBe(asked)
  })

  it("--depth 2 also expands what the first hop found", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const words = ["default", "discover", "chats", "designer", "--max-pages", "0", "--max-chats", "1"]
    await answer([...words, "--depth", "1"])
    expect(calls.fullChannel).toBe(1)
    await answer([...words, "--depth", "2", "--offline"])
    expect(calls.fullChannel).toBe(1)
    await answer([...words, "--depth", "2"])
    expect(calls.fullChannel).toBeGreaterThan(2)
  })
})

describe("tg <profile> discover messages", () => {
  it("finds kept posts with their links", async () => {
    const { answer, sync } = setUp()
    await sync()
    await answer(["default", "discover", "chats", "designer"])
    const found = await answer(["default", "discover", "messages", "ищу дизайнера"])
    expect(found.items[0]).toMatchObject({ link: "https://t.me/designer_feed/101", chat: "@designer_feed" })
    const words = ["default", "discover", "messages", "ищу дизайнера", "--also", "шрифтов"]
    const first = await answer([...words, "--limit", "1"])
    expect(first.page.has_more).toBe(true)
    const second = await answer([...words, "--limit", "1", "--page", "2"])
    expect(second.items[0].rank).toBe(2)
    expect((await answer([...words, "--all"])).items.length).toBeGreaterThanOrEqual(2)
  })

  it("ranks by meaning too when the model opens, and says so when it does not", async () => {
    const without = setUp()
    await without.sync()
    await without.answer(["default", "discover", "chats", "designer"])
    const words = await without.answer(["default", "discover", "messages", "ищу дизайнера"])
    expect(words.missing).toEqual([
      { field: "similarity", why: expect.stringMatching(/^ranked by words only: e5-small/) },
    ])
    expect(words.stderr).toMatch(/`tg default models download e5-small` adds ranking by meaning/)
    expect(words.items[0].similarity).toBeNull()

    let closed = 0
    const near: OpenPostEmbedder = async () => ({
      key: "fake:1",
      embed: async (texts) => texts.map(() => new Float32Array([1, 0])),
      close: async () => {
        closed++
      },
    })
    const withModel = setUp(near)
    await withModel.sync()
    await withModel.answer(["default", "discover", "chats", "designer"])
    const both = await withModel.answer(["default", "discover", "messages", "ищу дизайнера"])
    expect(both.missing).toBeUndefined()
    expect(both.stderr).toMatch(/embedding \d+ kept posts with e5-small/)
    expect(both.items[0]).toMatchObject({ link: "https://t.me/designer_feed/101", similarity: 1 })
    expect(both.items[0].why.at(-1)).toBe("near in meaning to the topic: 1.00")
    // Opened and closed once by `discover chats`, once by `discover messages`.
    expect(closed).toBe(2)
  })

  it("never spends Stars unasked: a paid search without --allow-stars only reports the price", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const paid = fakeTelegram(calls, {
      postSearchQuota: async () => ({ free: false, totalDaily: 10, remains: 0, stars: 10 }),
    })
    const found = await answer(["default", "discover", "messages", "designer", "--online"], paid)
    expect(calls.postSearchQuota).toBe(1)
    expect(calls.searchPosts).toBeUndefined()
    expect(found.missing[0].why).toMatch(/costs 10 Stars.*--allow-stars 10/)
    const over = await answer(["default", "discover", "messages", "designer", "--online", "--allow-stars", "5"], paid)
    expect(calls.searchPosts).toBeUndefined()
    expect(over.missing[0].why).toMatch(/more than --allow-stars 5/)
  })

  it("passes the price along only within --allow-stars", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    let paidWith: number | undefined
    const paid = fakeTelegram(calls, {
      postSearchQuota: async () => ({ free: false, totalDaily: 10, remains: 0, stars: 10 }),
      searchPosts: async (_query, { stars }) => {
        paidWith = stars
        return {
          posts: [{ chat: FEED, postId: 7, postedAt: "2026-12-12T10:00:00.000Z", text: "need a designer for a logo" }],
          next: { rate: 1, telegramId: FEED.telegramId, postId: 7 },
        }
      },
    })
    const found = await answer(["default", "discover", "messages", "designer", "--online", "--allow-stars", "10"], paid)
    expect(paidWith).toBe(10)
    expect(calls.searchPosts).toBe(1)
    expect(found.items[0].link).toBe("https://t.me/designer_feed/7")
  })

  it("a free search runs without a price", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    let paidWith: number | undefined = -1
    const free = fakeTelegram(calls, {
      searchPosts: async (_query, { stars }) => {
        paidWith = stars
        return {
          posts: [
            { chat: UI_DAILY, postId: 3, postedAt: "2026-12-12T10:00:00.000Z", text: "designer wanted", views: 40 },
          ],
        }
      },
    })
    const found = await answer(["default", "discover", "messages", "designer", "--online"], free)
    expect(paidWith).toBeUndefined()
    expect(found.items.map((item: { link: string }) => item.link)).toContain("https://t.me/ui_daily/3")
    expect(found.stderr).toMatch(/9 of 10 free searches left today \(as counted before this search\)/)
  })

  it("collapses reposted ads, reads more pages while they bring new texts, and reports the quota after", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const spam = [
      channel("-1001005550031", "ads_one", "Ads one", 10),
      channel("-1001005550032", "ads_two", "Ads two", 10),
      channel("-1001005550033", "ads_three", "Ads three", 10),
    ]
    const ad = "Designer  wanted!\nBest offer, write now"
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 13, 10, minute)).toISOString()
    const afters: (number | undefined)[] = []
    const paging = fakeTelegram(calls, {
      searchPosts: async (_query, { after }) => {
        afters.push(after?.postId)
        if (!after)
          return {
            posts: Array.from({ length: 9 }, (_, index) => ({
              chat: spam[index % 3] as PublicChat,
              postId: 100 - index,
              postedAt: at(59 - index),
              text: index % 2 === 0 ? ad : ad.toUpperCase(),
            })),
            next: { rate: 5, telegramId: "-1001005550033", postId: 92 },
            quotaAfter: { free: true, totalDaily: 10, remains: 8, stars: 0 },
          }
        if (after.postId === 92)
          return {
            posts: [{ chat: UI_DAILY, postId: 50, postedAt: at(1), text: "a designer for a small logo" }],
            next: { rate: 4, telegramId: UI_DAILY.telegramId, postId: 50 },
          }
        return {
          posts: [{ chat: spam[0] as PublicChat, postId: 10, postedAt: at(0), text: ad }],
          next: { rate: 3, telegramId: "-1001005550031", postId: 10 },
        }
      },
    })
    const found = await answer(["default", "discover", "messages", "designer", "--online"], paging)
    expect(afters).toEqual([undefined, 92, 50])
    expect(found.items).toHaveLength(2)
    const [first, second] = found.items
    expect(first).toMatchObject({ link: "https://t.me/ui_daily/50", copies: 1, copy_chats: 1 })
    expect(second).toMatchObject({ copies: 10, copy_chats: 3 })
    expect(found.stderr).toMatch(/8 of 10 free searches left today, 11 posts found, 2 different texts in 3 pages/)
  })

  it("lists every post Telegram's search returned, whatever word forms and order, on every page", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 13, 10, minute)).toISOString()
    const texts = [
      "Мой бот в Телеграме на Claude Code читает чаты",
      "Подключил MCP к телеге, теперь Claude кодит",
      "Как выгрузить всю переписку",
    ]
    const found = fakeTelegram(calls, {
      searchPosts: async () => ({
        posts: texts.map((text, index) => ({ chat: UI_DAILY, postId: 70 + index, postedAt: at(index), text })),
      }),
    })
    const topic = "Claude Code телеграм"
    const first = await answer(["default", "discover", "messages", topic, "--online", "--limit", "2"], found)
    expect(first.stderr).toMatch(/3 posts found, 3 different texts/)
    expect(first.items.map((item: { post_id: number }) => item.post_id)).toEqual([70, 71])
    const returned = `Telegram's post search returned it for "claude code телеграм"`
    expect(first.items[0].why).toEqual([
      returned,
      `has "claude", "code", "телеграм": 3 of 3 words of "claude code телеграм"`,
    ])
    expect(first.items[1].why).toEqual([returned, `has "claude", "телеграм": 2 of 3 words of "claude code телеграм"`])
    const second = await answer(
      ["default", "discover", "messages", topic, "--online", "--limit", "2", "--page", "2"],
      found,
    )
    expect(second.items.map((item: { post_id: number }) => item.post_id)).toEqual([72])
    expect(second.items[0]).toMatchObject({ why: [returned], matched: [] })
    expect(calls.searchPosts).toBe(1)
    const offline = await answer(["default", "discover", "messages", "чат в телеграме claude"])
    expect(offline.items.map((item: { post_id: number }) => item.post_id)).toEqual([70])
  })

  it("without Premium, the post search is skipped and the kept posts still answer", async () => {
    const { calls, answer, sync } = setUp()
    await sync()
    await answer(["default", "discover", "chats", "designer"])
    const noPremium = fakeTelegram(calls, {
      postSearchQuota: async () => {
        throw new CliError("permission_error", "Telegram Premium is required")
      },
    })
    const found = await answer(["default", "discover", "messages", "ищу дизайнера", "--online"], noPremium)
    expect(calls.searchPosts).toBeUndefined()
    expect(found.missing[0].why).toMatch(/not open to this account/)
    expect(found.items[0].link).toBe("https://t.me/designer_feed/101")
    const refusedSearch = fakeTelegram(calls, {
      searchPosts: async () => {
        throw new CliError("permission_error", "Telegram Premium is required")
      },
    })
    const after = await answer(["default", "discover", "messages", "ищу дизайнера", "--online"], refusedSearch)
    expect(after.missing[0].why).toMatch(/not open to this account/)
    expect(after.items[0].link).toBe("https://t.me/designer_feed/101")
  })

  it("an agent over MCP may not spend Stars", async () => {
    const { tg, sync } = setUp()
    await sync()
    const failures: unknown[] = []
    await tg(["default", "discover", "messages", "designer", "--online", "--allow-stars", "3"], undefined, {
      agent: { result: () => {}, failure: (error) => failures.push(error) },
    })
    expect(JSON.stringify(failures)).toMatch(/Stars are spent only from a terminal/)
  })

  it("refuses --allow-stars without --online", async () => {
    const { tg, sync } = setUp()
    await sync()
    const alone = await tg(["default", "discover", "messages", "designer", "--allow-stars", "3", "--json"])
    expect(alone.code).not.toBe(0)
    expect(alone.stderr).toMatch(/--allow-stars applies to --online only/)
  })
})
