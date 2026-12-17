import type { StoredChat } from "./db.js"

/**
 * Whether a stranger may post about their own thing in a chat, read from the rules the chat states: `restricted` when
 * the rules forbid ads or self-promotion or sell them through an admin, `allowed` only when they say so outright, and
 * `unknown` when they say neither. Silence is not permission: a wrong `allowed` costs the owner a ban.
 */
export type Posting = "allowed" | "restricted" | "unknown"

export interface PostingSignal {
  posting: Posting
  /** The words that decided it, with where they were found; `null` when nothing was found. */
  rule: string | null
}

/** No letter or digit before: JavaScript's `\b` knows only Latin letters, so it never matches beside Cyrillic. */
const phrase = (source: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})`, "iu")

/** Any of these, as one group; a word ending in `*` takes any ending ("реклам*" is "реклама", "рекламу"…). */
const anyOf = (...words: string[]) => `(?:${words.map((word) => word.replace(/(\p{L})\*/gu, "$1\\p{L}*")).join("|")})`

const WORD_END = "(?!\\p{L})"

/** What is forbidden or sold. Spam alone is not counted: "без спама" is in nearly every group's rules. */
const PROMO = anyOf("реклам*", "самопиар*", "пиар*", "самореклам*", "продаж*")
const FORBID = anyOf(
  "запрещ*",
  "под запретом",
  "нельзя",
  "не допуска*",
  "недопуст*",
  "не разреш*",
  // A whole word: "бан", not "банк"; "кик", not "кикстартер".
  `бан(?:им|ят|ю|а|ом)?${WORD_END}`,
  "забан*",
  `кик(?:аем)?${WORD_END}`,
  "удаля*",
  "удалени*",
)
/** Allowed only on a condition someone else controls: read as no, as the safer side. */
const ONLY_IF = anyOf(
  "только с разрешения",
  "с разрешения",
  "по согласованию",
  "после согласования",
  "платно",
  "за плату",
  "не приветству*",
)
/** "разрешен", not "разрешения"; "можно", not "можно ли". */
const PERMIT = anyOf(`разрешен(?:а|о|ы)?${WORD_END}`, "разрешается", "можно(?!\\s+ли)", "приветству*")
/** What a stranger would do with a post of their own, not talk about ads in general. */
const POST = anyOf("рекламировать*", "пиарить*", "публиковать*", "размещать*", "постить*", "рассказ* о себе")
const NEAR = "[^.!?\\n]{0,40}?"
const NOT = "(?<!не )"
const EN_PROMO = anyOf("ads", "advertising", "promotion", "self[- ]?promo*")
const DAYS = anyOf(
  "понедельник*",
  "вторник*",
  `сред(?:а|у|ам)${WORD_END}`,
  "четверг*",
  "пятниц*",
  "суббот*",
  "воскресень*",
  "выходн*",
)

const RESTRICTED: RegExp[] = [
  phrase(`${PROMO}${NEAR}${NOT}${FORBID}`),
  phrase(`${FORBID}${NEAR}${PROMO}`),
  // "платно" as a word: "бесплатно" says nothing about who may post.
  phrase(`${PROMO}${NEAR}(?<!\\p{L})${ONLY_IF}`),
  phrase(`без ${anyOf("рекламы", "самопиара", "пиара", "саморекламы")}`),
  phrase(
    `реклам\\p{L}*${NEAR}${anyOf("через", "у", "пишите", "писать", "обращаться к", "[:—–-]")}\\s*` +
      anyOf("админ*", "владел*", "@\\w+"),
  ),
  phrase(`по (?:вопросам )?${anyOf("рекламы", "размещения рекламы")}`),
  phrase(anyOf("прайс*", "расценк* на рекламу", "стоимость рекламы", "платн* реклам*", "реклама платн*")),
  phrase(`no ${anyOf("advertising", "ads", "self[- ]?promo*", "promotion", "promo")}`),
  phrase(`${EN_PROMO}(?: is| are)? ${anyOf("not allowed", "prohibited", "forbidden", "banned", "not permitted")}`),
  phrase(`(?:for )?${anyOf("ads", "advertising")}[^.!?\\n]{0,20}?${anyOf("contact", "dm", "write to", "@\\w+")}`),
  phrase("price ?list"),
]

const ALLOWED: RegExp[] = [
  phrase(`${anyOf(PROMO, "вакансии", "объявлени*")}${NEAR}${NOT}${PERMIT}`),
  phrase(`${NOT}${PERMIT}\\s+(?:\\p{L}+\\s+)?${POST}`),
  phrase(`${anyOf("самопиар*", "пиар*", "реклам*")}\\s+${anyOf("по", "в", "только по", "только в")}\\s+${DAYS}`),
  phrase(`${EN_PROMO}(?: is| are)? ${anyOf("allowed", "welcome", "ok", "permitted")}`),
  phrase("free posting"),
]

const quoted = (match: RegExpExecArray) => `«${match[0].replace(/\s+/g, " ").trim().slice(0, 80)}»`

/** The match that starts first in the text, so the phrase shown is the rule as the chat words it. */
const firstMatch = (patterns: readonly RegExp[], text: string) => {
  let first: RegExpExecArray | undefined
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match && (!first || match.index < first.index)) first = match
  }
  return first
}

/**
 * The chat's own words decide: its description (t.me's card or Telegram's `about`) and, for a group asked about, its
 * pinned message. A rule against ads outweighs one that allows something, as an unclear rule is safer read as no. A
 * channel takes no posts from anyone but its admins, whatever it says.
 */
export const postingOf = (chat: Pick<StoredChat, "kind" | "description" | "pinned">): PostingSignal => {
  const places: [string, string | null][] = [
    ["description", chat.description],
    ["pinned message", chat.pinned],
  ]
  for (const [where, text] of places) {
    const match = text ? firstMatch(RESTRICTED, text) : undefined
    if (match) return { posting: "restricted", rule: `${quoted(match)} in the ${where}` }
  }
  if (chat.kind === "channel") return { posting: "restricted", rule: "a channel: only its admins post" }
  for (const [where, text] of places) {
    const match = text ? firstMatch(ALLOWED, text) : undefined
    if (match) return { posting: "allowed", rule: `${quoted(match)} in the ${where}` }
  }
  return { posting: "unknown", rule: null }
}
