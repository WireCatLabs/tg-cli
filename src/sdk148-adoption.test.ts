import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { captureStreams, memoryKeyring, resolvePaths, writeSecurely } from "@wirecat/cli-base"
import { openStore, rememberAccount } from "@wirecat/cli-core"
import { beforeAll, describe, expect, it } from "vitest"
import { TG as app } from "./app.js"
import { run } from "./program.js"

const account = { provider: "telegram", account: "501" }
const profile = "sdk148-local"
const cli = async (words: string[], picked = profile) => {
  const streams = captureStreams()
  const code = await run([picked, ...words], {
    streams,
    tty: false,
    keyring: memoryKeyring(),
    adapter: () => {
      throw new Error("local commands must not connect")
    },
  })
  return { code, out: streams.stdout.join("\n"), err: streams.stderr.join("\n") }
}
beforeAll(async () => {
  rememberAccount(app, profile, account.account, process.env)
  rememberAccount(app, "sdk148-readonly", account.account, process.env)
  rememberAccount(app, "sdk148-denied", account.account, process.env)
  const store = await openStore()
  try {
    const chat = {
      id: "7",
      title: "Synthetic Group",
      kind: "group" as const,
      unreadCount: 0,
      lastMessageAt: null,
      participantsCount: null,
    }
    await store.chats.saveChats(account, [chat])
    await store.chats.saveChats({ ...account, account: "502" }, [chat])
    await store.messages.saveMessages(
      account,
      "7",
      [
        {
          id: "101",
          chatId: "7",
          senderId: "11",
          senderName: null,
          text: "synthetic invoice",
          timestamp: "2026-10-04T10:00:00Z",
          editedAt: null,
          outgoing: false,
          attachments: [],
          replyTo: null,
          forwardedFrom: null,
          reactions: null,
        },
      ],
      { via: "fixture" },
    )
  } finally {
    await store.close()
  }
  const paths = resolvePaths({ appName: app.appName, prefix: app.envPrefix })
  mkdirSync(paths.config, { recursive: true, mode: 0o700 })
  writeSecurely(
    join(paths.config, "config.json"),
    JSON.stringify({
      profiles: {
        "sdk148-readonly": { permissions: { tags: "readonly", searches: "readonly" } },
        "sdk148-denied": { permissions: { tags: "deny", searches: "deny" } },
      },
    }),
    0o600,
  )
})
describe("SDK148 local commands through the consumer", () => {
  it("keeps exact queries distinct from word-form searches and saves the choice", async () => {
    const forms = await cli(["search", "messages", "invoices", "--json"])
    const exact = await cli(["search", "messages", "invoices", "--exact", "--json"])
    expect(forms.code, forms.err).toBe(0)
    expect(exact.code, exact.err).toBe(0)
    expect(JSON.parse(forms.out).items).toHaveLength(1)
    expect(JSON.parse(exact.out).items).toEqual([])
    const count = await cli(["stats", "messages", "show", "invoices", "--exact", "--json"])
    expect(count.code, count.err).toBe(0)
    const saved = await cli(["searches", "create", "exact-invoices", "invoices", "--exact", "--json"])
    expect(saved.code, saved.err).toBe(0)
    const reused = await cli(["search", "messages", "--saved", "exact-invoices", "--json"])
    expect(reused.code, reused.err).toBe(0)
    expect(JSON.parse(reused.out).items).toEqual([])
    const history = JSON.parse((await cli(["searches", "history", "--json"])).out).items
    const second = JSON.parse((await cli(["searches", "history", "--limit", "1", "--page", "2", "--json"])).out)
    const every = JSON.parse((await cli(["searches", "history", "--all", "--json"])).out)
    expect(history.length).toBeGreaterThan(1)
    expect(second).toMatchObject({ items: [history[1]], page: { limit: 1 } })
    expect(every.items).toEqual(history)
    expect((await cli(["searches", "delete", "exact-invoices", "--json"])).code).toBe(0)
  })

  it("tags one account's chat and searches it without a network connection", async () => {
    const added = await cli(["tags", "add", "Work", "--chat", "7", "--json"])
    expect(added.code, added.err).toBe(0)
    expect(JSON.parse(added.out).item).toMatchObject({ added: ["work"] })
    const listed = await cli(["tags", "list", "tag:work", "type:chat", "--json"])
    expect(JSON.parse(listed.out).items).toHaveLength(1)
    const found = await cli(["search", "messages", "tag:work", "--json"])
    expect(found.code, found.err).toBe(0)
    expect(JSON.parse(found.out).items.map((m: { ref: string }) => m.ref)).toEqual(["msg:telegram/501/7/101"])
    const store = await openStore()
    try {
      expect(await store.tags.tags({ provider: account.provider, account: "502" }, {})).toEqual([])
    } finally {
      await store.close()
    }
    expect((await cli(["tags", "remove", "work", "--chat", "7", "--json"])).code).toBe(0)
  })
  it("keeps local tags and saved queries on a readonly resource, and refuses them where denied", async () => {
    const tagged = await cli(["tags", "add", "x", "--chat", "7", "--json"], "sdk148-readonly")
    expect(tagged.code, tagged.err).toBe(0)
    const saved = await cli(["searches", "create", "kept", "invoice", "--json"], "sdk148-readonly")
    expect(saved.code, saved.err).toBe(0)
    expect((await cli(["tags", "remove", "x", "--chat", "7", "--json"], "sdk148-readonly")).code).toBe(0)
    expect((await cli(["searches", "delete", "kept", "--json"], "sdk148-readonly")).code).toBe(0)
    expect((await cli(["tags", "add", "x", "--chat", "7", "--json"], "sdk148-denied")).code).toBe(5)
    expect((await cli(["searches", "create", "blocked", "invoice", "--json"], "sdk148-denied")).code).toBe(5)
  })
  it("runs saved query parameters and honors no-record without deleting named searches", async () => {
    expect((await cli(["searches", "create", "invoices", "invoice", "--chat", "7", "--json"])).code).toBe(0)
    expect((await cli(["searches", "clear", "--json"])).code).toBe(0)
    const found = await cli(["search", "messages", "--saved", "invoices", "--no-record", "--json"])
    expect(found.code, found.err).toBe(0)
    expect(JSON.parse(found.out).items).toHaveLength(1)
    expect(JSON.parse((await cli(["searches", "history", "--json"])).out).items).toEqual([])
    expect(JSON.parse((await cli(["searches", "list", "--json"])).out).items).toHaveLength(1)
  })
  it("clears owner-maintenance flood state without opening a connection", async () => {
    const cleared = await cli(["flood", "clear", "--json"])
    expect(cleared.code, cleared.err).toBe(0)
    expect(JSON.parse(cleared.out).item).toMatchObject({ cleared: { deadlines: [], send_block: null } })
  })
  it("allows reply sending, with an audience of everyone by default (owner, 2026-11-14)", async () => {
    const status = await cli(["replies", "status", "--json"])
    expect(status.code, status.err).toBe(0)
    expect(JSON.parse(status.out).item).toMatchObject({ send: "allow", audience: { reply: "all", allow: 0 } })
    expect(JSON.parse(status.out).item).not.toHaveProperty("testers")
  })
})
