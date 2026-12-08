import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { captureStreams, memoryKeyring } from "@wirecat/cli-base"
import { type CommandInfo, describeProgram } from "@wirecat/cli-base/commands"
import { describe, expect, it } from "vitest"
import { chat, message, scripted } from "./testing/scripted.js"
import { createProgram, run } from "./whole-program.js"

const telegram = scripted({
  chat: async () => ({ ...chat, members: [] }),
  contact: async () => ({ id: "777", name: "Ana", username: null, description: null, lastMessagedAt: null, chats: [] }),
  around: async () => [{ ...message("42"), anchor: true }],
})

const PLACEHOLDER: Record<string, string> = {
  chat: "Valencia",
  message: "42",
  person: "Ana",
  "run-id": "none",
  text: "hi",
  // `store backup x` wrote a real store file into the checkout, and it was committed once.
  file: join(process.env.WCTG_TEST_SANDBOX ?? tmpdir(), "store-backup.db"),
}

/** Options a command needs so the suite writes nothing outside its sandbox. */
const CONFINED: Record<string, string[]> = {
  "doctor reports create": ["--output", join(process.env.WCTG_TEST_SANDBOX ?? tmpdir(), "report.json")],
}

const leaves = (list: readonly CommandInfo[]): CommandInfo[] =>
  list.flatMap((one) => (one.commands.length > 0 ? leaves(one.commands) : [one]))

describe("the stdout contract", () => {
  // `mcp serve` speaks MCP on stdout until stdin closes, so one JSON value is not its contract.
  const commands = leaves(describeProgram(createProgram())).filter(
    (one) => !["help", "mcp serve"].includes(one.path.join(" ")),
  )

  it.each(commands.map((one) => [one.path.join(" "), one] as const))(
    "**%s --json** prints one JSON value when it succeeds and nothing when it fails",
    async (_name, command) => {
      const streams = captureStreams()
      const args = command.arguments.map((one) => PLACEHOLDER[one.name] ?? "x")
      const code = await run([...command.path, ...args, ...(CONFINED[command.path.join(" ")] ?? []), "--json"], {
        streams,
        tty: false,
        stdin: Object.assign(Readable.from(["hi"]), { isTTY: false }),
        keyring: memoryKeyring(),
        env: { ...process.env, WCTG_API_ID: "1", WCTG_API_HASH: "h" },
        adapter: () => telegram,
        update: { fetch: async () => new Response("{}", { status: 404 }), spawn: () => 1 },
        system: {
          platform: "linux",
          uid: 1000,
          entry: ["/usr/bin/node", "/opt/tg/dist/bin/tg.js"],
          run: async () => ({ code: 0, stdout: "", stderr: "" }),
          // A PID nothing holds; PID 1 is alive, and `server` would take it for a serve still starting.
          spawn: () => 2 ** 22 + 12345,
          pause: async () => {},
        },
      })

      if (code === 0) {
        expect(streams.stdout).toHaveLength(1)
        expect(() => JSON.parse(streams.stdout[0] ?? "")).not.toThrow()
      } else {
        expect(streams.stdout).toEqual([])
      }
    },
  )
})
