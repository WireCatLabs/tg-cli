import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { captureStreams } from "@wirecat/cli-base"
import { type Seed, type ServeEventOptions, serveEventCases } from "@wirecat/cli-core/testing"
import { describe, expect, it, vi } from "vitest"
import { sessionFile } from "../paths.js"
import { run } from "../program.js"
import { SeededClient, telegramIds } from "../testing/seeded-client.js"

const stand = vi.hoisted(() => ({ seed: undefined as unknown, client: undefined as unknown }))

vi.mock("./mtcute.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mtcute.js")>()),
  TelegramClient: function TelegramClient() {
    stand.client = new SeededClient(stand.seed as Seed)
    return stand.client
  },
}))
vi.mock("./storage.js", () => ({ openSessionStorage: async () => ({}) }))

let profiles = 0

const start: ServeEventOptions["start"] = async ({ env, seed }) => {
  stand.seed = seed
  profiles += 1
  const profile = `serve-events-${profiles}`
  const session = sessionFile(profile, env)
  mkdirSync(dirname(session), { recursive: true })
  writeFileSync(session, "")
  const ended = new AbortController()
  const streams = captureStreams()
  const running = run([profile, "serve", "--json"], {
    streams,
    tty: false,
    env: { ...env, WCTG_API_ID: "1", WCTG_API_HASH: "0".repeat(32) },
    signal: ended.signal,
  })
  await expect.poll(() => streams.stderr.join(""), { timeout: 5_000 }).toContain('"code":"listening"')
  return {
    account: { provider: "telegram", account: String(seed.account?.id) },
    deliver: (event) => (stand.client as SeededClient).push(event),
    stop: async () => {
      ended.abort()
      expect(await running).toBe(0)
    },
  }
}

describe("tg serve keeps what Telegram pushes", () => {
  for (const { name, run: check } of serveEventCases({ start, ids: telegramIds })) it(name, check)
})
