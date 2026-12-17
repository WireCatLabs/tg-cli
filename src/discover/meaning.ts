import { createHash } from "node:crypto"
import { isCliError } from "@wirecat/cli-base"
import type { DiscoveryDb, VectorTable } from "./db.js"

/**
 * The model that ranks kept posts by meaning. e5-small, not the store's default: with the words it found 12 different
 * leads in the top 10 of 6 owner queries against 8 by words alone, ahead of EmbeddingGemma's 10, and it embeds 2,010
 * posts in 25 s on a laptop's CPU (prototype, 2026-12-15).
 */
export const MEANING_MODEL = "e5-small"

/**
 * cli-core's floor for e5-small: a post less near than this is listed only when its words matched, or every kept post
 * would be a result. It ranks nothing: the order comes from the ranks, as the prototype measured.
 */
export const MEANING_FLOOR = 0.8

/**
 * At most this many texts the words missed are listed, the nearest first. e5's cosines sit close together (0.82 to
 * 0.88 across the top 10 of the owner's queries), so the floor alone let 600 to 1,400 of 1,860 kept texts through.
 */
export const MEANING_NEAREST = 100

export interface PostEmbedder {
  /** Which model and size the vectors are, so a vector of another model is never compared with them. */
  readonly key: string
  embed(texts: string[], kind: "query" | "passage"): Promise<Float32Array[]>
  close(): Promise<void>
}

export type OpenPostEmbedder = () => Promise<PostEmbedder>

/** How near each kept post of a candidate chat is to the topic, by row id; or why nothing could be said. */
export type Nearness =
  | { model: string; cosine: Map<number, number>; embedded: number }
  | { model: string; unavailable: string; notInstalled: boolean }

/** Small enough that a batch of the longest posts stays far below the embedder's 1 MB a call. */
const BATCH = 32

export const textHash = (text: string): string => createHash("sha256").update(text).digest("hex")

const dot = (a: Float32Array, b: Float32Array): number => {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] as number) * (b[i] as number)
  return sum
}

/**
 * Each kept post's cosine to the nearest of the terms. A post is embedded once, the first search that sees it; the
 * vector is kept in discovery.db by its text's hash, so copies share one and an edited post gets a new one. A model
 * that cannot be opened or fails while embedding leaves the words alone, with the reason for the caller to show.
 */
export const nearness = async (
  db: DiscoveryDb,
  terms: readonly string[],
  open: OpenPostEmbedder,
  note: (line: string) => void,
): Promise<Nearness> => {
  const all = db.database.prepare("SELECT text FROM posts").all()
  db.forgetVectors(new Set(all.map((row) => textHash(String(row.text)))))
  const rows = db.database
    .prepare("SELECT p.id, p.text FROM posts p JOIN chats c ON c.id = p.chat_id WHERE c.status = 'candidate'")
    .all()
    .map((row) => ({ id: Number(row.id), text: String(row.text), hash: textHash(String(row.text)) }))
  return nearnessOf(db, "post_vectors", rows, terms, open, (count) =>
    note(
      `embedding ${count} kept post${count === 1 ? "" : "s"} with ${MEANING_MODEL} to rank them ` +
        "by meaning; later searches reuse the vectors",
    ),
  )
}

/** A text to embed: its row id, and the hash its vector is kept under. */
export interface Embeddable {
  id: number
  text: string
  hash: string
}

/**
 * Each row's cosine to the nearest of the terms, by row id. A text is embedded once and its vector kept in `table` by
 * its hash. A model that cannot be opened or fails while embedding leaves the words alone, with the reason.
 */
export const nearnessOf = async (
  db: DiscoveryDb,
  table: VectorTable,
  rows: readonly Embeddable[],
  terms: readonly string[],
  open: OpenPostEmbedder,
  embedding: (count: number) => void,
): Promise<Nearness> => {
  if (rows.length === 0 || terms.length === 0) return { model: MEANING_MODEL, cosine: new Map(), embedded: 0 }
  let embedder: PostEmbedder
  try {
    embedder = await open()
  } catch (error) {
    if (isCliError(error) && error.code === "cancelled") throw error
    return {
      model: MEANING_MODEL,
      unavailable: messageOf(error),
      notInstalled: isCliError(error) && error.code === "configuration_error",
    }
  }
  try {
    const kept = db.vectors(embedder.key, table)
    const texts = new Map<string, string>()
    for (const row of rows) if (!kept.has(row.hash)) texts.set(row.hash, row.text)
    const missing = [...texts.entries()]
    if (missing.length > 0) embedding(missing.length)
    for (let start = 0; start < missing.length; start += BATCH) {
      const batch = missing.slice(start, start + BATCH)
      const vectors = await embedder.embed(
        batch.map(([, text]) => text),
        "passage",
      )
      const made = new Map(batch.map(([hash], index) => [hash, vectors[index] as Float32Array]))
      db.saveVectors(embedder.key, made, table)
      for (const [hash, vector] of made) kept.set(hash, vector)
    }
    const queries = await embedder.embed([...terms], "query")
    const cosine = new Map<number, number>()
    for (const row of rows) {
      const vector = kept.get(row.hash)
      if (vector)
        cosine.set(
          row.id,
          queries.reduce((best, query) => Math.max(best, dot(query, vector)), -1),
        )
    }
    return { model: MEANING_MODEL, cosine, embedded: missing.length }
  } catch (error) {
    // The words already ranked every post: a model that breaks midway costs the meaning half, not the answer.
    if (isCliError(error) && error.code === "cancelled") throw error
    return { model: MEANING_MODEL, unavailable: `embedding failed: ${messageOf(error)}`, notInstalled: false }
  } finally {
    // A close that fails must not hide the answer, or the error that came first.
    await embedder.close().catch(() => {})
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
