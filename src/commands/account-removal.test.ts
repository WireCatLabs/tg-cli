import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { captureStreams, type KeyringStore, memoryKeyring } from "@wirecat/cli-base"
import { holdLock, lockPath, openCache, rememberAccount } from "@wirecat/cli-core"
import { describe, expect, it, vi } from "vitest"
import { TG } from "../app.js"
import { DiscoveryDb, discoveryPath } from "../discover/db.js"
import { SavedSearches } from "../discover/searches.js"
import { run } from "../program.js"
import { TELEGRAM_REMOVAL } from "./account-removal.js"

const telegram = vi.hoisted(() => ({ loggedOut: [] as string[], failWith: undefined as Error | undefined }))

vi.mock("../telegram/adapter.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../telegram/adapter.js")>()
  return {
    ...original,
    TelegramAdapter: {
      open: async ({ sessionPath }: { sessionPath: string }) => ({
        logout: async () => {
          if (telegram.failWith) throw telegram.failWith
          telegram.loggedOut.push(sessionPath)
        },
        close: async () => {},
      }),
    },
  }
})

const SERVICE = TG.appName

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), "tg-account-remove-"))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WCTG_CONFIG_DIR: join(root, "config"),
    WCTG_STATE_DIR: join(root, "state"),
    WCTG_CACHE_DIR: join(root, "cache"),
    MESSAGING_STORE: join(root, "m.db"),
  }
  mkdirSync(join(root, "config"), { recursive: true })
  writeFileSync(join(root, "config", "config.json"), JSON.stringify({ profiles: { personal: {}, work: {} } }))
  const sessions = join(root, "state", "sessions")
  mkdirSync(sessions, { recursive: true })
  for (const profile of ["personal", "work"]) {
    writeFileSync(join(sessions, `${profile}.session`), "synthetic")
    writeFileSync(join(sessions, `${profile}.session-wal`), "synthetic")
    mkdirSync(join(root, "state", "bots", profile), { recursive: true })
    writeFileSync(join(root, "state", "bots", profile, "mtproto-1.session"), "synthetic")
  }
  const keyring = memoryKeyring({
    [`${SERVICE}:personal:api`]: JSON.stringify({ id: 1, hash: "h" }),
    [`${SERVICE}:work:api`]: JSON.stringify({ id: 2, hash: "h" }),
    [`${SERVICE}:proxy:profile:personal`]: "synthetic",
    [`${SERVICE}:proxy:profile:work`]: "synthetic",
    [`${SERVICE}:bot:personal`]: "synthetic",
  })
  return { root, env, keyring, sessions }
}

const tg = async (argv: string[], { env, keyring }: { env: NodeJS.ProcessEnv; keyring: KeyringStore }) => {
  const streams = captureStreams()
  const code = await run(argv, { streams, tty: false, env, keyring })
  const out = streams.stdout.join("")
  return { code, item: out ? JSON.parse(out).item : undefined }
}

const held = (keyring: KeyringStore, account: string) => keyring.get(SERVICE, account) !== null

describe("account remove", () => {
  it("**logs out on Telegram and forgets only this profile** with --keep-data", async () => {
    const here = setup()
    telegram.loggedOut = []

    const { code, item } = await tg(["personal", "account", "remove", "--keep-data", "--yes", "--json"], here)

    expect(code).toBe(0)
    expect(item.revoked).toBe(true)
    expect(telegram.loggedOut).toEqual([join(here.sessions, "personal.session")])
    expect(existsSync(join(here.sessions, "personal.session"))).toBe(false)
    expect(existsSync(join(here.sessions, "personal.session-wal"))).toBe(false)
    expect(existsSync(join(here.root, "state", "bots", "personal"))).toBe(false)
    expect(held(here.keyring, "personal:api")).toBe(false)
    expect(held(here.keyring, "proxy:profile:personal")).toBe(false)
    expect(existsSync(join(here.sessions, "work.session"))).toBe(true)
    expect(existsSync(join(here.root, "state", "bots", "work", "mtproto-1.session"))).toBe(true)
    expect(held(here.keyring, "work:api")).toBe(true)
    expect(held(here.keyring, "proxy:profile:work")).toBe(true)
    expect(held(here.keyring, "bot:personal")).toBe(true)
  })

  it("**--delete-data removes the same sign-in files** and answers that the data went", async () => {
    const here = setup()

    const { code, item } = await tg(["work", "account", "remove", "--delete-data", "--yes", "--json"], here)

    expect(code).toBe(0)
    expect(item.data).toBe("deleted")
    expect(existsSync(join(here.sessions, "work.session"))).toBe(false)
    expect(existsSync(join(here.sessions, "personal.session"))).toBe(true)
  })

  it("**--delete-data deletes the account's rows in discovery.db**, and no other account's", async () => {
    const here = setup()
    rememberAccount(TG, "personal", "500", here.env)
    rememberAccount(TG, "work", "600", here.env)
    const path = discoveryPath(here.env)
    const db = await DiscoveryDb.open(path)
    const { id } = db.saveChat({ telegramId: "-1001", kind: "channel", title: "Synthetic" })
    const other = db.saveChat({ telegramId: "-1002", kind: "channel", title: "Synthetic 2" })
    for (const account of ["500", "600"]) {
      db.observe(id, account, { source: "search_posts", query: "logo" })
      db.connect(id, other.id, "link", account)
      db.callsToday(account, 1)
      const searches = SavedSearches.open(db, account)
      searches.save("logos", "logo", [], false)
      db.database
        .prepare("INSERT INTO reported_posts VALUES (?, '-1001', 1, 'logo', 'logos', ?)")
        .run(account, new Date().toISOString())
    }
    db.close()
    const rows = async () => {
      const read = await openCache(path)
      try {
        const count = (table: string) =>
          read
            .prepare(`SELECT account FROM ${table} ORDER BY account`)
            .all()
            .map((row) => String(row.account))
        return ["observations", "edges", "calls", "saved_searches", "reported_posts"].map(count)
      } finally {
        read.close()
      }
    }
    const entry = { kind: "store", target: `telegram:500 in ${path}` }

    const kept = await tg(["personal", "account", "remove", "--keep-data", "--dry-run", "--json"], here)
    expect(kept.item.kept).toContainEqual(expect.objectContaining(entry))
    expect(await rows()).toEqual(Array(5).fill(["500", "600"]))

    const { code, item } = await tg(["personal", "account", "remove", "--delete-data", "--yes", "--json"], here)
    expect(code).toBe(0)
    expect(item.removed).toContainEqual(entry)
    expect(await rows()).toEqual(Array(5).fill(["600"]))
  })

  it("**--dry-run changes nothing** and logs nothing out", async () => {
    const here = setup()
    telegram.loggedOut = []

    const { code } = await tg(["personal", "account", "remove", "--keep-data", "--dry-run", "--json"], here)

    expect(code).toBe(0)
    expect(telegram.loggedOut).toEqual([])
    expect(existsSync(join(here.sessions, "personal.session"))).toBe(true)
    expect(held(here.keyring, "personal:api")).toBe(true)
  })

  it("**succeeds on a profile that is already signed out** and logs nothing out", async () => {
    const here = setup()
    telegram.loggedOut = []
    for (const suffix of ["", "-wal"]) rmSync(join(here.sessions, `work.session${suffix}`))

    const { code, item } = await tg(["work", "account", "remove", "--keep-data", "--yes", "--json"], here)

    expect(code).toBe(0)
    expect(item.revoked).toBeNull()
    expect(telegram.loggedOut).toEqual([])
    expect(held(here.keyring, "work:api")).toBe(false)
  })

  it("**keeps everything when Telegram refuses the log out**", async () => {
    const here = setup()
    telegram.failWith = new Error("network down")

    const { code } = await tg(["personal", "account", "remove", "--keep-data", "--yes", "--json"], here)
    telegram.failWith = undefined

    expect(code).not.toBe(0)
    expect(existsSync(join(here.sessions, "personal.session"))).toBe(true)
    expect(held(here.keyring, "personal:api")).toBe(true)
  })

  it("**refuses while tg serve holds the profile** and signs nothing out", async () => {
    const here = setup()
    const lock = lockPath(TG, "personal", here.env)
    mkdirSync(dirname(lock), { recursive: true, mode: 0o700 })
    holdLock(lock, { pid: process.pid, startedAt: new Date().toISOString() })
    telegram.loggedOut = []

    const { code } = await tg(["personal", "account", "remove", "--keep-data", "--yes", "--json"], here)

    expect(code).not.toBe(0)
    expect(telegram.loggedOut).toEqual([])
    expect(existsSync(join(here.sessions, "personal.session"))).toBe(true)
  })

  it("**does not log out at Telegram when the run may not revoke**, but forgets its own session file", async () => {
    const here = setup()
    telegram.loggedOut = []

    const signed = await TELEGRAM_REMOVAL.signOut("personal", {
      env: here.env,
      keyring: here.keyring,
      mayRevoke: false,
    })

    expect(signed).toEqual({ revoked: false, removed: ["the Telegram session"] })
    expect(telegram.loggedOut).toEqual([])
    expect(existsSync(join(here.sessions, "personal.session"))).toBe(false)
  })
})
