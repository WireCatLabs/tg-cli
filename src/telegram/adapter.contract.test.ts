import { mkdtempSync } from "node:fs"
import { join } from "node:path"
import { contractCases, type Seed } from "@wirecat/cli-core/testing"
import { describe, it, vi } from "vitest"
import { SeededClient, telegramIds } from "../testing/seeded-client.js"
import { TelegramAdapter } from "./adapter.js"

const stand = vi.hoisted(() => ({ seed: undefined as unknown }))

vi.mock("./mtcute.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./mtcute.js")>()
  return {
    ...real,
    TelegramClient: function TelegramClient() {
      return new SeededClient(stand.seed as Seed)
    },
  }
})
vi.mock("./storage.js", () => ({ openSessionStorage: async () => ({}) }))

const connect = (seed: Seed) => {
  stand.seed = seed
  return TelegramAdapter.open({
    credentials: { id: 1, hash: "h" },
    sessionPath: join(mkdtempSync(join(process.env.WCTG_TEST_SANDBOX ?? "", "contract-")), "default.session"),
  })
}

describe("TelegramAdapter keeps the port's promises", () => {
  for (const one of contractCases({ connect, ids: telegramIds }))
    it(one.name, async (context) => {
      const result = await one.run()
      if (result) context.skip(result.skipped)
    })
})
