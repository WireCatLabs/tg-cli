/**
 * `@mtcute/node` without its dependency on `better-sqlite3`: tg keeps sessions in the runtime's own SQLite
 * (`storage.ts`), and `better-sqlite3` is a native module whose install script package managers block or warn about.
 * The Node glue below is adapted from `@mtcute/node` 0.32.7 (MIT, THIRD_PARTY_NOTICES); the rest is mtcute's own
 * packages, re-exported as `@mtcute/node` does.
 */
import { createCipheriv, createHash, createHmac, pbkdf2, randomFillSync } from "node:crypto"
import { createReadStream, ReadStream } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import { createRequire } from "node:module"
import * as os from "node:os"
import { basename } from "node:path"
import { Readable } from "node:stream"
import { format } from "node:util"
import { deflateSync, gunzipSync } from "node:zlib"
import { performHttpProxyHandshake, performSocksHandshake } from "@fuman/net"
import { connectTcp, connectTls, nodeReadableToFuman } from "@fuman/node"
import {
  BaseMtProxyTransport,
  createProxyTransportFactory,
  IntermediatePacketCodec,
  type IPacketCodec,
  type ITelegramStorageProvider,
  performHandshakeWithAbort,
  type TelegramTransport,
  type UploadFileLike,
} from "@mtcute/core"
import {
  type BaseTelegramClientOptions,
  BaseTelegramClient as CoreBaseClient,
  TelegramClient as CoreClient,
  type TelegramClientOptions,
} from "@mtcute/core/client.js"
import { BaseCryptoProvider, type IAesCtr, type ICryptoProvider, type IEncryptionScheme } from "@mtcute/core/utils.js"
import { ige256Decrypt, ige256Encrypt, initSync, SIMD_AVAILABLE } from "@mtcute/wasm"

export { HttpProxyConnectionError, SocksProxyConnectionError } from "@fuman/net"
export * from "@mtcute/core"
export * from "@mtcute/html-parser"
export * from "@mtcute/markdown-parser"

type Platform = NonNullable<BaseTelegramClientOptions["platform"]>
type NormalizedFile = { file?: UploadFileLike; fileSize?: number; fileName?: string }
type Dc = Parameters<TelegramTransport["connect"]>[0]
type Endpoint = Parameters<BaseMtProxyTransport["_connectTcp"]>[0]

export class NodeCryptoProvider extends BaseCryptoProvider implements ICryptoProvider {
  createAesCtr(key: Uint8Array, iv: Uint8Array): IAesCtr {
    const cipher = createCipheriv(`aes-${key.length * 8}-ctr`, key, iv)
    return { process: (data) => cipher.update(data) }
  }

  pbkdf2(
    password: Uint8Array,
    salt: Uint8Array,
    iterations: number,
    keylen = 64,
    algo = "sha512",
  ): Promise<Uint8Array> {
    return new Promise((resolve, reject) =>
      pbkdf2(password, salt, iterations, keylen, algo, (error, buffer) => (error ? reject(error) : resolve(buffer))),
    )
  }

  sha1(data: Uint8Array): Uint8Array {
    return createHash("sha1").update(data).digest()
  }

  sha256(data: Uint8Array): Uint8Array {
    return createHash("sha256").update(data).digest()
  }

  hmacSha256(data: Uint8Array, key: Uint8Array): Uint8Array {
    return createHmac("sha256", key).update(data).digest()
  }

  gzip(data: Uint8Array, maxSize: number): Uint8Array | null {
    try {
      return deflateSync(data, { maxOutputLength: maxSize })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") return null
      throw error
    }
  }

  gunzip(data: Uint8Array): Uint8Array {
    return gunzipSync(data)
  }

  randomFill(buffer: Uint8Array): void {
    randomFillSync(buffer)
  }

  async initialize(): Promise<void> {
    const file = SIMD_AVAILABLE ? "mtcute-simd.wasm" : "mtcute.wasm"
    initSync(await readFile(createRequire(import.meta.url).resolve(`@mtcute/wasm/${file}`)))
  }

  createAesIge(key: Uint8Array, iv: Uint8Array): IEncryptionScheme {
    return {
      encrypt: (data) => ige256Encrypt(data, key, iv),
      decrypt: (data) => ige256Decrypt(data, key, iv),
    }
  }
}

const levelNames = ["", "ERR", "WRN", "INF", "DBG", "VRB"]

const exitCallbacks = new Set<() => void>()
const exitHandlers = new Map<string, () => void>()
let exitHooked = false
let exiting = false

const onExit = (manualExit: boolean, signal: number, event: string) => {
  const handler = () => {
    if (exiting) return
    exiting = true
    for (const callback of exitCallbacks) callback()
    for (const [name, registered] of exitHandlers) process.off(name, registered)
    if (manualExit) process.kill(process.pid, signal)
  }
  process.on(event, handler)
  exitHandlers.set(event, handler)
}

export class NodePlatform implements Platform {
  getDeviceModel(): string {
    return `Node.js/${process.version} (${os.type()} ${os.arch()})`
  }

  getDefaultLogLevel(): number | null {
    const level = Number.parseInt(process.env.MTCUTE_LOG_LEVEL ?? "", 10)
    return Number.isNaN(level) ? null : level
  }

  // stderr, not mtcute's console.log: stdout carries only a command's data.
  log(_color: number, level: number, tag: string, fmt: string, args: unknown[]): void {
    process.stderr.write(
      `${format(`%s [%s] [%s] ${fmt}`, new Date().toISOString(), levelNames[level], tag, ...args)}\n`,
    )
  }

  beforeExit(callback: () => void): () => void {
    if (!exitHooked) {
      exitHooked = true
      onExit(true, 0, "beforeExit")
      onExit(true, 2, "SIGINT")
      onExit(true, 15, "SIGTERM")
      onExit(false, 15, "exit")
    }
    exitCallbacks.add(callback)
    return () => exitCallbacks.delete(callback)
  }

  async normalizeFile(file: UploadFileLike): Promise<NormalizedFile | null> {
    const stream = typeof file === "string" ? createReadStream(file) : file
    if (stream instanceof ReadStream) {
      const path = stream.path.toString()
      return { file: nodeReadableToFuman(stream), fileName: basename(path), fileSize: (await stat(path)).size }
    }
    if (stream instanceof Readable) return { file: nodeReadableToFuman(stream) }
    return null
  }
}

const tcp = async (address: string, port: number, abortSignal: AbortSignal) => {
  const connection = await connectTcp({ address, port }, abortSignal)
  connection.setNoDelay(true)
  connection.setKeepAlive(true)
  return connection
}

export class TcpTransport implements TelegramTransport {
  connect(dc: Dc, abortSignal: AbortSignal) {
    return tcp(dc.ipAddress, dc.port, abortSignal)
  }

  packetCodec(): IPacketCodec {
    return new IntermediatePacketCodec()
  }
}

interface ProxySettings {
  host: string
  port: number
  user?: string
  password?: string
}

export class HttpProxyTcpTransport implements TelegramTransport {
  constructor(
    readonly proxy: ProxySettings & { tls?: boolean; tlsOptions?: Parameters<typeof connectTls>[0]["extraOptions"] },
  ) {}

  async connect(dc: Dc, abortSignal: AbortSignal) {
    const connection = this.proxy.tls
      ? await connectTls(
          { address: this.proxy.host, port: this.proxy.port, extraOptions: this.proxy.tlsOptions },
          abortSignal,
        )
      : await connectTcp({ address: this.proxy.host, port: this.proxy.port }, abortSignal)
    connection.setNoDelay(true)
    connection.setKeepAlive(true)
    return performHandshakeWithAbort(connection, abortSignal, () =>
      performHttpProxyHandshake(connection, connection, this.proxy, { address: dc.ipAddress, port: dc.port }),
    )
  }

  packetCodec(): IPacketCodec {
    return new IntermediatePacketCodec()
  }
}

export class SocksProxyTcpTransport implements TelegramTransport {
  constructor(readonly proxy: ProxySettings & { version?: 4 | 5 }) {}

  async connect(dc: Dc, abortSignal: AbortSignal) {
    const connection = await tcp(this.proxy.host, this.proxy.port, abortSignal)
    return performHandshakeWithAbort(connection, abortSignal, () =>
      performSocksHandshake(connection, connection, this.proxy, { address: dc.ipAddress, port: dc.port }),
    )
  }

  packetCodec(): IPacketCodec {
    return new IntermediatePacketCodec()
  }
}

export class MtProxyTcpTransport extends BaseMtProxyTransport {
  _connectTcp(endpoint: Endpoint, abortSignal: AbortSignal) {
    return tcp(endpoint.address, endpoint.port, abortSignal)
  }
}

export const proxyTransportFromUrl = createProxyTransportFactory({
  SocksProxyTcpTransport,
  HttpProxyTcpTransport,
  MtProxyTcpTransport,
})

type NodeClientOptions = Exclude<TelegramClientOptions, { client: unknown }> & { storage: ITelegramStorageProvider }

/** tg always passes its own storage; `@mtcute/node` would open `better-sqlite3` without one. */
export class TelegramClient extends CoreClient {
  constructor({ disableUpdates, skipConversationUpdates, updates, ...base }: NodeClientOptions) {
    super({
      client: new CoreBaseClient({
        ...base,
        crypto: base.crypto ?? new NodeCryptoProvider(),
        transport: base.transport ?? new TcpTransport(),
        platform: base.platform ?? new NodePlatform(),
      }),
      ...(disableUpdates === undefined ? {} : { disableUpdates }),
      ...(skipConversationUpdates === undefined ? {} : { skipConversationUpdates }),
      ...(updates === undefined ? {} : { updates }),
    })
  }
}
