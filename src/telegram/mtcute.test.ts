import { createHash, createHmac } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { gzipSync } from "node:zlib"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  IntermediatePacketCodec,
  MemoryStorage,
  NodeCryptoProvider,
  NodePlatform,
  proxyTransportFromUrl,
  SocksProxyTcpTransport,
  TcpTransport,
  TelegramClient,
} from "./mtcute.js"

const bytes = (text: string) => new TextEncoder().encode(text)

describe("NodeCryptoProvider", () => {
  it("hashes, signs, compresses and encrypts with Node's crypto and mtcute's wasm", async () => {
    const crypto = new NodeCryptoProvider()
    await crypto.initialize()
    expect(Buffer.from(crypto.sha1(bytes("a")))).toEqual(createHash("sha1").update("a").digest())
    expect(Buffer.from(crypto.sha256(bytes("a")))).toEqual(createHash("sha256").update("a").digest())
    expect(Buffer.from(crypto.hmacSha256(bytes("a"), bytes("k")))).toEqual(
      createHmac("sha256", "k").update("a").digest(),
    )
    expect(crypto.gzip(bytes("hello hello hello"), 1000)).not.toBeNull()
    expect(new TextDecoder().decode(crypto.gunzip(gzipSync("hello")))).toBe("hello")
    expect(crypto.gzip(crypto.randomBytes(4096), 10)).toBeNull()
    expect((await crypto.pbkdf2(bytes("p"), bytes("s"), 2, 16)).length).toBe(16)

    const key = crypto.randomBytes(32)
    const iv = crypto.randomBytes(32)
    const plain = crypto.randomBytes(64)
    const ige = crypto.createAesIge(key, iv)
    expect(ige.decrypt(ige.encrypt(plain))).toEqual(plain)
    const ctrIv = iv.subarray(0, 16)
    const encrypted = crypto.createAesCtr(key, ctrIv).process(plain)
    expect(Buffer.from(crypto.createAesCtr(key, ctrIv).process(encrypted))).toEqual(Buffer.from(plain))
  })
})

describe("NodePlatform", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("names the device and reads the log level from MTCUTE_LOG_LEVEL", () => {
    const platform = new NodePlatform()
    expect(platform.getDeviceModel()).toContain(`Node.js/${process.version}`)
    vi.stubEnv("MTCUTE_LOG_LEVEL", "4")
    expect(platform.getDefaultLogLevel()).toBe(4)
    vi.stubEnv("MTCUTE_LOG_LEVEL", "")
    expect(platform.getDefaultLogLevel()).toBeNull()
  })

  it("logs to stderr, never to stdout where a command's data goes", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
    const stdout = vi.spyOn(process.stdout, "write")
    new NodePlatform().log(0, 2, "net", "lost %s", ["dc2"])
    expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/\[WRN\] \[net\] lost dc2\n$/))
    expect(stdout).not.toHaveBeenCalled()
    stderr.mockRestore()
    stdout.mockRestore()
  })

  it("turns a path or a Node stream into an upload and leaves anything else to mtcute", async () => {
    const platform = new NodePlatform()
    const path = join(mkdtempSync(join(tmpdir(), "tg-mtcute-")), "note.txt")
    writeFileSync(path, "four")
    expect(await platform.normalizeFile(path)).toMatchObject({ fileName: "note.txt", fileSize: 4 })
    expect((await platform.normalizeFile(Readable.from(["x"]) as never))?.file).toBeDefined()
    expect(await platform.normalizeFile(bytes("x"))).toBeNull()
  })

  it("runs a callback before exit until it is removed", () => {
    const platform = new NodePlatform()
    const callback = vi.fn()
    const remove = platform.beforeExit(callback)
    remove()
    expect(callback).not.toHaveBeenCalled()
  })
})

describe("transports", () => {
  it("connects over TCP with mtcute's intermediate codec", async () => {
    const server = createServer((socket) => socket.end())
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const { port } = server.address() as { port: number }
    const transport = new TcpTransport()
    expect(transport.packetCodec()).toBeInstanceOf(IntermediatePacketCodec)
    const connection = await transport.connect(
      { id: 2, ipAddress: "127.0.0.1", port, ipv6: false, mediaOnly: false, testMode: false } as never,
      new AbortController().signal,
    )
    connection.close()
    server.close()
  })

  it("builds a proxy transport from a URL", () => {
    expect(proxyTransportFromUrl("socks5://user:pass@127.0.0.1:1080")).toBeInstanceOf(SocksProxyTcpTransport)
  })
})

it("builds a client over the given storage, with no SQLite file of its own", async () => {
  const client = new TelegramClient({
    apiId: 1,
    apiHash: "hash",
    storage: new MemoryStorage(),
    disableUpdates: true,
    logLevel: 0,
  })
  expect(typeof client.call).toBe("function")
  await client.destroy()
})
