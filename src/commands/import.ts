import { annotate } from "@wirecat/cli-base/commands"
import {
  type AccountKey,
  itemOf,
  LOCAL_WRITE,
  type MessageStore,
  messengerContext,
  renderAnswer,
  snakeKeys,
} from "@wirecat/cli-core"
import { Command } from "commander"
import type { DesktopExport, ImportedChat } from "../telegram/desktop-export.js"
import { TELEGRAM } from "./context.js"

const BATCH = 1000

interface Counts {
  chats: { new: number; known: number; left: number }
  messages: { new: number; unchanged: number }
}

/**
 * Only what the store does not hold yet: a message or chat a sync saved carries more than the export (reactions,
 * views, links, topics), and writing the export's copy over it would lose that.
 */
const importChat = async (
  store: MessageStore,
  account: AccountKey,
  chat: ImportedChat,
  counts: Counts,
  write: boolean,
) => {
  const known = (await store.chats.chatKind(account, chat.id)) !== undefined
  if (known) counts.chats.known++
  else {
    counts.chats.new++
    if (chat.left) counts.chats.left++
  }
  const fresh = []
  for (const message of chat.messages) {
    if (known && (await store.messages.message(account, message.id, { chatId: chat.id }))) counts.messages.unchanged++
    else fresh.push(message)
  }
  counts.messages.new += fresh.length
  if (!write) return
  if (!known) {
    const newest = chat.messages.reduce<string | null>(
      (at, one) => (at && at > one.timestamp ? at : one.timestamp),
      null,
    )
    await store.chats.saveChats(account, [
      {
        id: chat.id,
        title: chat.title,
        kind: chat.kind,
        lastMessageAt: newest,
        // A chat the account still had stays as a sync would make it; a later full chat list marks it if it is gone.
        ...(chat.left ? { membershipState: "left" as const } : {}),
      },
    ])
  }
  for (let at = 0; at < fresh.length; at += BATCH)
    await store.messages.saveMessages(account, chat.id, fresh.slice(at, at + BATCH), { via: "import" })
}

/** `import` — a Telegram Desktop JSON export into this profile's own history, as a sync would have saved it. */
export const importCommand = (): Command =>
  annotate(new Command("import"), {
    output: { entity: "telegram_import" },
    effects: LOCAL_WRITE,
    examples: ["tg personal import ~/Downloads/Telegram/result.json --dry-run"],
  })
    .summary("load a Telegram Desktop JSON export into this profile's local store")
    .description(
      "load result.json from Telegram Desktop's export (Settings → Advanced → Export Telegram data, format JSON) " +
        "or one chat's export into this profile's local store, keyed as a sync keys chats and messages: what the " +
        "store already holds is left as it is, so a second import or a later sync adds no copies. Chats the " +
        "account had left are marked left. Service messages are skipped; attachments are named, never copied. " +
        "Nothing connects to Telegram",
    )
    .argument("<path>", "result.json of a full export, or the JSON of one chat's export")
    .option("--dry-run", "count what would be added and skipped; change nothing")
    .action(async function (this: Command, path: string) {
      const context = messengerContext(this, TELEGRAM)
      const dryRun = this.opts<{ dryRun?: boolean }>().dryRun === true
      const answer = await context.withStore(
        async (store, account) => {
          const { readDesktopExport } = await import("../telegram/desktop-export.js")
          const parsed: DesktopExport = readDesktopExport(path, account.account)
          const counts: Counts = { chats: { new: 0, known: 0, left: 0 }, messages: { new: 0, unchanged: 0 } }
          for (const chat of parsed.chats) await importChat(store, account, chat, counts, !dryRun)
          return { profile: context.profile, account: account.account, dryRun, ...counts, skipped: parsed.skipped }
        },
        dryRun ? { readOnly: true } : {},
      )
      renderAnswer(this, context, itemOf(snakeKeys(answer)))
    })
