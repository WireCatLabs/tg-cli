import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CliError, captureStreams, memoryKeyring } from "@wirecat/cli-base"
import { describe, expect, it } from "vitest"
import type { OpenPostEmbedder } from "./discover/meaning.js"
import type { DiscoveryTelegram, PostPage, PublicChat } from "./discover/port.js"
import { run } from "./program.js"
import { chat, scripted } from "./testing/scripted.js"

// Every chat, name and text below is invented.
const channel = (telegramId: string, username: string, title: string): PublicChat => ({
  telegramId,
  username,
  kind: "channel",
  title,
  members: 100,
  joined: false,
})
const BOTS = channel("-1001007770001", "bots_daily", "Bots daily")
const NOTES = channel("-1001007770002", "notes_people", "Notes people")
const ADS = channel("-1001007770003", "ads_again", "Ads again")

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()

const noModel: OpenPostEmbedder = async () => {
  throw new CliError("configuration_error", "The explicit local embedding model is not installed")
}

interface Calls {
  quota: number
  search: string[]
}

const telegramWith = (calls: Calls, pages: Record<string, PostPage>, remains = 9): DiscoveryTelegram => ({
  searchPublic: async () => [],
  resolveUsername: async () => undefined,
  recommendations: async () => [],
  fullChannel: async () => ({}),
  messageText: async () => undefined,
  postSearchQuota: async () => {
    calls.quota++
    return remains > 0
      ? { free: true, totalDaily: 10, remains, stars: 0 }
      : { free: false, totalDaily: 10, remains: 0, stars: 10 }
  },
  searchPosts: async (query) => {
    calls.search.push(query)
    remains = Math.max(0, remains - 1)
    return {
      ...(pages[query] ?? { posts: [] }),
      quotaAfter: { free: remains > 0, totalDaily: 10, remains, stars: remains > 0 ? 0 : 10 },
    }
  },
})

const PAGES: Record<string, PostPage> = {
  "claude telegram": {
    posts: [
      { chat: BOTS, postId: 11, postedAt: hoursAgo(5), text: "Хочу чтобы claude читал мой telegram и отвечал" },
      { chat: BOTS, postId: 12, postedAt: hoursAgo(24 * 20), text: "claude telegram бот, старый пост" },
      { chat: ADS, postId: 3, postedAt: hoursAgo(2), text: "Claude telegram интеграция за 5 минут!!!" },
    ],
    next: { rate: 1, telegramId: ADS.telegramId, postId: 3 },
  },
  "второй мозг": {
    posts: [
      { chat: NOTES, postId: 7, postedAt: hoursAgo(10), text: "Собираю второй мозг из заметок и переписки" },
      { chat: BOTS, postId: 11, postedAt: hoursAgo(5), text: "Хочу чтобы claude читал мой telegram и отвечал" },
    ],
  },
}

const setUp = (postEmbedder: OpenPostEmbedder = noModel) => {
  const root = mkdtempSync(join(tmpdir(), "tg-discover-searches-"))
  const env = {
    ...process.env,
    MESSAGING_STORE: join(root, "store", "messages.db"),
    WCTG_CONFIG_DIR: join(root, "config"),
    WCTG_STATE_DIR: join(root, "state"),
    WCTG_API_ID: "1",
    WCTG_API_HASH: "h",
  }
  const calls: Calls = { quota: 0, search: [] }
  let telegram = telegramWith(calls, PAGES)
  let signedIn = false
  const tg = async (
    argv: string[],
    output: Partial<ReturnType<typeof captureStreams>> = {},
  ): Promise<{ code: number; stdout: string; stderr: string }> => {
    if (!signedIn) {
      signedIn = true
      // The first sync makes the profile and its store, as the owner's first `tg` run does.
      expect((await tg(["default", "messages", "list", chat.id, "--json"])).code).toBe(0)
    }
    const streams = captureStreams()
    const code = await run(argv, {
      postEmbedder,
      streams: { ...streams, ...output },
      tty: false,
      keyring: memoryKeyring(),
      env,
      webFetch: async () => new Response("", { status: 404 }),
      sleep: async () => {},
      adapter: () =>
        scripted({
          self: () => "1",
          history: async () => ({ items: [], hasMore: false }),
          discovery: () => telegram,
        }),
    })
    return { code, stdout: streams.stdout.join(""), stderr: streams.stderr.join("") }
  }
  const answer = async (argv: string[]) => {
    const result = await tg([...argv, "--json"])
    expect(result.code, result.stderr).toBe(0)
    return { ...JSON.parse(result.stdout), stderr: result.stderr }
  }
  const quotaLeft = (remains: number) => {
    telegram = telegramWith(calls, PAGES, remains)
  }
  return { calls, tg, answer, quotaLeft }
}

const searches = ["default", "discover", "searches"]
const failure = (result: { stdout: string; stderr: string }): string =>
  String(JSON.parse(result.stdout || result.stderr).error.message)
const links = (found: { items: { link: string }[] }) => found.items.map((item) => item.link)

describe("tg <profile> discover searches", () => {
  it("creates, lists and deletes saved searches; a name is saved once unless --replace", async () => {
    const { tg, answer } = setUp()
    const made = await answer([...searches, "create", "agent-tg", "claude telegram", "--also", "claude телеграм"])
    expect(made.item).toMatchObject({ name: "agent-tg", topic: "claude telegram", also: ["claude телеграм"] })
    const again = await tg([...searches, "create", "agent-tg", "other", "--json"])
    expect(again.code).not.toBe(0)
    expect(failure(again)).toMatch(/saved already; --replace overwrites it/)
    await answer([...searches, "create", "agent-tg", "claude telegram", "--replace"])
    await answer([...searches, "create", "brain", "второй мозг"])
    expect((await answer([...searches, "list"])).items.map((item: { name: string }) => item.name)).toEqual([
      "agent-tg",
      "brain",
    ])
    expect((await answer([...searches, "delete", "brain"])).item.name).toBe("brain")
    const missing = await tg([...searches, "delete", "brain", "--json"])
    expect(failure(missing)).toMatch(/no discover search named "brain"/)
    expect((await tg([...searches, "create", "Bad Name", "x"])).code).not.toBe(0)
  })

  it("run --online asks Telegram within the budget, lists fresh posts once, and --new reports each once", async () => {
    const { calls, answer } = setUp()
    await answer([...searches, "create", "agent-tg", "claude telegram"])
    await answer([...searches, "create", "brain", "второй мозг"])

    const first = await answer([...searches, "run", "--new", "--online"])
    expect(calls.search.sort()).toEqual(["claude telegram", "второй мозг"])
    expect(links(first)).toEqual(
      expect.arrayContaining(["https://t.me/bots_daily/11", "https://t.me/ads_again/3", "https://t.me/notes_people/7"]),
    )
    expect(links(first)).not.toContain("https://t.me/bots_daily/12")
    const both = first.items.find((item: { link: string }) => item.link === "https://t.me/bots_daily/11")
    expect(both).toMatchObject({ new: true })
    expect(both.searches.sort()).toEqual(["agent-tg", "brain"])
    expect(first.items.filter((item: { link: string }) => item.link === both.link)).toHaveLength(1)

    const second = await answer([...searches, "run", "--new"])
    expect(second.items).toEqual([])
    const all = await answer([...searches, "run"])
    expect(all.items.length).toBe(first.items.length)
    expect(all.items.every((item: { new: boolean }) => item.new === false)).toBe(true)

    const wider = await answer([...searches, "run", "agent-tg", "--since-time", "30d"])
    expect(links(wider)).toContain("https://t.me/bots_daily/12")
    expect(calls.search).toHaveLength(2)
  })

  it("**lists the posts of a --new run again when it could not print them**", async () => {
    const { tg, answer } = setUp()
    await answer([...searches, "create", "agent-tg", "claude telegram"])
    await answer([...searches, "run", "--online"])
    const broken = await tg([...searches, "run", "--new", "--json"], {
      data: () => {
        throw new Error("the disk is full")
      },
    })
    expect(broken.code).not.toBe(0)

    expect((await answer([...searches, "run", "--new"])).items.length).toBeGreaterThan(0)
    expect((await answer([...searches, "run", "--new"])).items).toEqual([])
  })

  it("a repost of a reported text in another chat is not new", async () => {
    const { answer, quotaLeft } = setUp()
    await answer([...searches, "create", "brain", "второй мозг"])
    await answer([...searches, "run", "--new", "--online"])
    PAGES["второй мозг"]?.posts.push({
      chat: ADS,
      postId: 99,
      postedAt: hoursAgo(1),
      text: "Собираю  второй мозг из заметок и переписки",
    })
    quotaLeft(9)
    try {
      const again = await answer([...searches, "run", "--new", "--online"])
      expect(links(again)).not.toContain("https://t.me/ads_again/99")
    } finally {
      PAGES["второй мозг"]?.posts.pop()
    }
  })

  it("lists one reposted text once in a run even when two searches keep different copies", async () => {
    const { answer } = setUp()
    const text = "Нужен агент, который читает переписку в телеграм и почту"
    PAGES["агент переписка"] = { posts: [{ chat: BOTS, postId: 41, postedAt: hoursAgo(3), text }] }
    PAGES["агент почта"] = { posts: [{ chat: NOTES, postId: 42, postedAt: hoursAgo(3), text }] }
    try {
      await answer([...searches, "create", "a-chats", "агент переписка"])
      await answer([...searches, "create", "b-mail", "агент почта"])
      const found = await answer([...searches, "run", "--new", "--online"])
      const copies = found.items.filter((item: { text: string }) => item.text === text)
      expect(copies).toHaveLength(1)
      expect(copies[0].searches.sort()).toEqual(["a-chats", "b-mail"])
      expect((await answer([...searches, "run", "--new"])).items).toEqual([])
    } finally {
      delete PAGES["агент переписка"]
      delete PAGES["агент почта"]
    }
  })

  it("using the last free search on the last planned search is no missing part", async () => {
    const { calls, answer, quotaLeft } = setUp()
    await answer([...searches, "create", "agent-tg", "claude telegram"])
    quotaLeft(1)
    const done = await answer([...searches, "run", "--online"])
    expect(calls.search).toEqual(["claude telegram"])
    expect(done.missing).toBeUndefined()
    await answer([...searches, "create", "brain", "второй мозг"])
    quotaLeft(1)
    const cut = await answer([...searches, "run", "--online", "--max-searches", "2"])
    expect(calls.search).toHaveLength(2)
    expect(cut.missing[0].why).toMatch(/free post searches are used up/)
  })

  it("--max-pages reads later pages of a search, --limit keeps the best posts of each", async () => {
    const { calls, answer } = setUp()
    await answer([...searches, "create", "agent-tg", "claude telegram"])
    await answer([...searches, "run", "--online", "--max-pages", "2"])
    expect(calls.search).toEqual(["claude telegram", "claude telegram"])
    const one = await answer([...searches, "run", "--limit", "1"])
    expect(one.items).toHaveLength(1)
  })

  it("--max-searches and --max-pages cap the calls; searches asked longest ago go first", async () => {
    const { calls, answer } = setUp()
    for (const [name, topic] of [
      ["a-one", "claude telegram"],
      ["b-two", "второй мозг"],
      ["c-three", "mcp whatsapp"],
    ])
      await answer([...searches, "create", name as string, topic as string])
    await answer([...searches, "run", "--online", "--max-searches", "2"])
    expect(calls.search).toEqual(["claude telegram", "второй мозг"])
    await answer([...searches, "run", "--online", "--max-searches", "1"])
    expect(calls.search.at(-1)).toBe("mcp whatsapp")
    const listed = await answer([...searches, "list"])
    expect(listed.items.every((item: { searched_at: string | null }) => item.searched_at !== null)).toBe(true)
  })

  it("stops asking at the first search the free quota does not cover, and never pays Stars", async () => {
    const { calls, answer, quotaLeft } = setUp()
    await answer([...searches, "create", "agent-tg", "claude telegram"])
    await answer([...searches, "create", "brain", "второй мозг"])
    quotaLeft(0)
    const found = await answer([...searches, "run", "--online"])
    expect(calls.search).toEqual([])
    expect(calls.quota).toBe(1)
    expect(found.missing[0].why).toMatch(/stopped asking Telegram: the free searches for today are used up/)
  })

  it("opens the meaning model once for every search of a run, and closes it", async () => {
    let opened = 0
    let closed = 0
    const counting: OpenPostEmbedder = async () => {
      opened++
      return {
        key: "fake:1",
        embed: async (texts) => texts.map(() => new Float32Array([1, 0])),
        close: async () => {
          closed++
        },
      }
    }
    const { answer } = setUp(counting)
    await answer([...searches, "create", "agent-tg", "claude telegram"])
    await answer([...searches, "create", "brain", "второй мозг"])
    const found = await answer([...searches, "run", "--online"])
    expect(found.items.length).toBeGreaterThan(0)
    expect([opened, closed]).toEqual([1, 1])
  })

  it("names an unknown saved search", async () => {
    const { tg } = setUp()
    const result = await tg([...searches, "run", "nothing-here", "--json"])
    expect(result.code).not.toBe(0)
    expect(failure(result)).toMatch(/no discover search named "nothing-here"/)
  })
})
