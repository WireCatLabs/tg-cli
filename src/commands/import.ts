import { CliError } from "@wirecat/cli-base"
import { annotate } from "@wirecat/cli-base/commands"
import {
  type AccountKey,
  itemOf,
  LOCAL_WRITE,
  levelFor,
  type Message,
  type MessageStore,
  type MessengerContext,
  messengerContext,
  renderAnswer,
  runsLong,
  snakeKeys,
} from "@wirecat/cli-core"
import { Command } from "commander"
import type { ExportBatch, ImportedChat } from "../telegram/desktop-export.js"
import { TELEGRAM } from "./context.js"

const PERMISSION = "store.import"

interface Counts {
  chats: { new: number; known: number; left: number }
  messages: { new: number; unchanged: number }
}

/** The same gate as cli-core's `store import`: `ask` by default, so an unattended run needs --yes. */
const refuseUnpermitted = (context: MessengerContext, yes: boolean) => {
  const { settings } = context
  const { level, key } = levelFor(settings.permissions, PERMISSION)
  if (level === "allow" || (level === "ask" && (yes || context.agent))) return
  const source = `permissions.${key} is ${level}, from the ${settings.permissionSources[key ?? ""] ?? "default"}`
  if (level === "ask")
    throw new CliError(
      "confirmation_required",
      `import writes into profile ${settings.profile}'s store (${source}) — ` +
        "add --yes, or --dry-run to see the counts",
      { permission: PERMISSION },
    )
  throw new CliError("permission_error", `profile ${settings.profile} does not let ${PERMISSION} write (${source})`, {
    permission: PERMISSION,
  })
}

/** A person the store already knows keeps the name a sync saved: the export holds the name as it was back then. */
const knownNames = (store: MessageStore, provider: AccountKey["provider"]) => {
  const names = new Map<string, string | null>()
  return async (message: Message): Promise<Message> => {
    const { senderId } = message
    if (senderId === null || message.senderIsChat) return message
    if (!names.has(senderId)) {
      const person = await store.people.personOf({ provider, id: senderId })
      const identity = person?.identities.find((one) => one.provider === provider && one.id === senderId)
      names.set(senderId, identity?.name ?? null)
    }
    const name = names.get(senderId)
    return name ? { ...message, senderName: name } : message
  }
}

/**
 * Only what the store does not hold yet: a message or chat a sync saved carries more than the export (reactions,
 * views, links, topics), and writing the export's copy over it would lose that. Answers whether the store knew it.
 */
const openChat = async (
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
  if (write && !known)
    await store.chats.saveChats(account, [
      {
        id: chat.id,
        title: chat.title,
        kind: chat.kind,
        lastMessageAt: chat.lastMessageAt,
        // A chat the account still had stays as a sync would make it; a later full chat list marks it if it is gone.
        ...(chat.left ? { membershipState: "left" as const } : {}),
        ...(chat.searchable === false ? { searchable: false as const } : {}),
      },
    ])
  return known
}

const importBatch = async (
  store: MessageStore,
  account: AccountKey,
  { chat, messages }: ExportBatch,
  known: boolean,
  counts: Counts,
  write: boolean,
  named: (message: Message) => Promise<Message>,
) => {
  const fresh = []
  for (const message of messages) {
    if (known && (await store.messages.message(account, message.id, { chatId: chat.id }))) counts.messages.unchanged++
    else fresh.push(message)
  }
  counts.messages.new += fresh.length
  if (write && fresh.length > 0)
    await store.messages.saveMessages(account, chat.id, await Promise.all(fresh.map(named)), { via: "import" })
}

/**
 * `import` — a Telegram Desktop JSON export into this profile's own history, as a sync would have saved it. A full
 * archive takes minutes (a synthetic 687 MB one, 6 min), and a run cut short keeps what it saved: a second run skips it.
 */
export const importCommand = (): Command =>
  runsLong(
    annotate(new Command("import"), {
      output: { entity: "telegram_import" },
      effects: LOCAL_WRITE,
      examples: [
        "tg personal import ~/Downloads/Telegram/result.json --yes",
        "tg personal import ~/Downloads/Telegram/result.json --yes --timeout 30m",
      ],
    })
      .summary("load a Telegram Desktop JSON export into this profile's local store")
      .description(
        "load result.json from Telegram Desktop's export (Settings → Advanced → Export Telegram data, format JSON) " +
          "or one chat's export into this profile's local store, keyed as a sync keys chats and messages: what the " +
          "store already holds is left as it is, so a second import or a later sync adds no copies. Chats the " +
          "account had left are marked left. Service messages are skipped; attachments are named, never copied. " +
          "Nothing connects to Telegram. Asks for --yes unless permissions.store.import is allow",
      )
      .argument("<path>", "result.json of a full export, or the JSON of one chat's export")
      .option("--dry-run", "count what would be added and skipped; change nothing")
      .action(async function (this: Command, path: string) {
        const context = messengerContext(this, TELEGRAM)
        const dryRun = this.opts<{ dryRun?: boolean }>().dryRun === true
        const yes = this.optsWithGlobals<{ yes?: boolean }>().yes === true
        const answer = await context.withStore(
          async (store, account) => {
            if (!dryRun) refuseUnpermitted(context, yes)
            const { readDesktopExport } = await import("../telegram/desktop-export.js")
            // The deadline's own error does not say how to go on, so a long import says it once, while it runs.
            let told = false
            const say = (line: string) => {
              context.renderer.note(
                told
                  ? line
                  : `${line} — if it stops at its time limit, run it again (what it saved is kept) or add --timeout 30m`,
              )
              told = true
            }
            const exported = await readDesktopExport(path, account.account, say)
            const counts: Counts = { chats: { new: 0, known: 0, left: 0 }, messages: { new: 0, unchanged: 0 } }
            const named = knownNames(store, account.provider)
            let chat: ImportedChat | undefined
            let known = false
            for await (const batch of exported.batches) {
              if (batch.chat !== chat) {
                chat = batch.chat
                known = await openChat(store, account, chat, counts, !dryRun)
              }
              await importBatch(store, account, batch, known, counts, !dryRun, named)
            }
            return { profile: context.profile, account: account.account, dryRun, ...counts, skipped: exported.skipped }
          },
          dryRun ? { readOnly: true } : {},
        )
        renderAnswer(this, context, itemOf(snakeKeys(answer)))
      }),
  )
