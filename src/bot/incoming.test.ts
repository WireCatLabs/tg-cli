import { describe, expect, it } from "vitest"
import { type TgMessage, toEvent } from "./map.js"

const GROUP = { id: -100, type: "supergroup" as const, title: "Team" }
const ANN = { id: 5, first_name: "Ann" }

const received = (content: object) => {
  const message = { message_id: 7, date: 1_761_200_000, chat: GROUP, from: ANN, ...content } as TgMessage
  const event = toEvent({ update_id: 1, message }, "1")
  if (event.event !== "message") throw new Error("not a message")
  return event.message
}

const place = { latitude: 39.47, longitude: -0.38 }

describe("a message a person sends the bot", () => {
  it.each([
    {
      kind: "a sticker",
      content: { sticker: { file_id: "s", emoji: "🙂" } },
      text: "",
      attachments: [{ kind: "sticker", title: "🙂", providerRef: { fileId: "s" } }],
    },
    {
      kind: "a round video",
      content: { video_note: { file_id: "v", duration: 4 } },
      text: "",
      attachments: [{ kind: "video_note", duration: 4, providerRef: { fileId: "v" } }],
    },
    {
      kind: "an animation, which comes as a document too",
      content: { animation: { file_id: "a", mime_type: "video/mp4" }, document: { file_id: "a" } },
      text: "",
      attachments: [{ kind: "video", mime: "video/mp4", providerRef: { fileId: "a" } }],
    },
    {
      kind: "a place",
      content: { location: place },
      text: "",
      attachments: [{ kind: "location", url: "geo:39.47,-0.38" }],
    },
    {
      kind: "a venue, which comes as a location too",
      content: { location: place, venue: { location: place, title: "Shop", address: "Main St 1" } },
      text: "Shop, Main St 1",
      attachments: [{ kind: "location", url: "geo:39.47,-0.38", title: "Shop, Main St 1" }],
    },
    {
      kind: "a contact card",
      content: {
        contact: {
          phone_number: "+70000000002",
          first_name: "Ann",
          last_name: "Lee",
          user_id: 9,
          vcard:
            "BEGIN:VCARD\r\nTEL;TYPE=cell:+7 000 000-00-02\r\nitem1.TEL:+70000000003\r\nEMAIL:ann@example.com\r\nEND:VCARD",
        },
      },
      text: "Ann Lee, +70000000002, +70000000003, ann@example.com",
      attachments: [
        {
          kind: "contact",
          name: "Ann Lee",
          contact: { name: "Ann Lee", firstName: "Ann", lastName: "Lee", phone: "+70000000002", userId: "9" },
        },
      ],
    },
    {
      kind: "a story",
      content: { story: { id: 3, chat: { id: -200, type: "channel", username: "news" } } },
      text: "",
      attachments: [{ kind: "story", url: "https://t.me/news/s/3" }],
    },
    {
      kind: "a die",
      content: { dice: { emoji: "🎲", value: 3 } },
      text: "🎲 3",
      attachments: [{ kind: "dice" }],
    },
    {
      kind: "a game",
      content: { game: { title: "Chess", description: "Play a friend", photo: [] } },
      text: "Chess\nPlay a friend",
      attachments: [{ kind: "game", title: "Chess" }],
    },
    {
      kind: "an invoice",
      content: { invoice: { title: "Mug", description: "Blue", currency: "EUR", total_amount: 950 } },
      text: "Mug\nBlue",
      attachments: [{ kind: "invoice", title: "Mug" }],
    },
    {
      kind: "a checklist",
      content: {
        checklist: {
          title: "Trip",
          tasks: [
            { id: 1, text: "tickets", completion_date: 1 },
            { id: 2, text: "bags" },
          ],
        },
      },
      text: "Trip\n[x] tickets\n[ ] bags",
      attachments: [{ kind: "todo", title: "Trip" }],
    },
    {
      kind: "a web app's form",
      content: { web_app_data: { button_text: "Book", data: '{"day":"Friday"}' } },
      text: 'Book\n{"day":"Friday"}',
      attachments: [],
    },
    {
      kind: "a rich message",
      content: {
        rich_message: {
          blocks: [
            { type: "paragraph", text: ["Doors at ", { type: "bold", text: "10" }] },
            { type: "list", items: [{ label: "1.", blocks: [{ type: "paragraph", text: "Hall A" }] }] },
          ],
        },
      },
      text: "Doors at 10\n1.\nHall A",
      attachments: [],
    },
    { kind: "a service message", content: { new_chat_title: "Team 2" }, text: "[new_chat_title]", attachments: [] },
    { kind: "a kind newer than tg", content: { hologram: {} }, text: "[hologram]", attachments: [] },
  ])("is kept with what it holds: $kind", ({ content, text, attachments }) => {
    expect(received(content)).toMatchObject({ text, attachments })
  })

  it("keeps a poll's question and answers, as the personal account does", () => {
    const poll = { id: "1", question: "Friday?", total_voter_count: 2, options: [{ text: "Yes", voter_count: 2 }] }
    expect(received({ poll })).toMatchObject({
      attachments: [{ kind: "poll", title: "Friday?" }],
      providerMetadata: { poll: { question: "Friday?", voters: 2, answers: [{ text: "Yes", voters: 2 }] } },
    })
  })

  it("prefers the text and the caption a message has", () => {
    expect(received({ text: "hi" }).text).toBe("hi")
    expect(received({ caption: "look", photo: [{ file_id: "p" }] }).text).toBe("look")
  })
})

describe("where a message comes from", () => {
  it.each([
    {
      origin: { type: "user", sender_user: { id: 8, first_name: "Bob" } },
      from: { id: "", senderId: "8", senderName: "Bob" },
    },
    {
      origin: { type: "hidden_user", sender_user_name: "Bob" },
      from: { id: "", senderId: null, senderName: "Bob" },
    },
    { origin: { type: "chat", sender_chat: GROUP }, from: { id: "", senderId: "-100", senderName: "Team" } },
    {
      origin: { type: "channel", chat: { id: -200, type: "channel", title: "News" }, message_id: 3 },
      from: { id: "3", senderId: "-200", senderName: "News" },
    },
  ])("names who wrote a forward: $origin.type", ({ origin, from }) => {
    expect(received({ text: "fwd", forward_origin: { date: 1, ...origin } }).forwardedFrom).toMatchObject({
      ...from,
      timestamp: "1970-01-01T00:00:01.000Z",
      text: "",
    })
  })

  it("**names the chat a message was sent as**, not Telegram's stand-in user", () => {
    const post = received({ text: "news", sender_chat: { id: -200, type: "channel", title: "News" } })
    expect(post).toMatchObject({ senderId: "-200", senderName: "News", senderIsChat: true, outgoing: null })
  })

  it("**does not call the linked channel's own post a forward**: a rule against forwards would delete it", () => {
    const channel = { id: -200, type: "channel", title: "News" }
    const post = received({
      text: "news",
      sender_chat: channel,
      is_automatic_forward: true,
      forward_origin: { type: "channel", date: 1, chat: channel, message_id: 3 },
    })
    expect(post).toMatchObject({ senderId: "-200", forwardedFrom: null })
  })

  it("keeps the topic, and no reply to the message that made it", () => {
    const made = { message_id: 3, date: 1, chat: GROUP, from: ANN, forum_topic_created: { name: "Trips" } }
    const topic = { text: "hi", is_topic_message: true, message_thread_id: 3 }
    const plain = received({ ...topic, reply_to_message: made })
    expect(plain).toMatchObject({ threadId: "3", replyTo: null })
    expect(plain).not.toHaveProperty("replyToId")
    const answer = { message_id: 4, date: 1, chat: GROUP, from: ANN, sticker: { file_id: "s" } }
    expect(received({ ...topic, reply_to_message: answer })).toMatchObject({
      replyToId: "4",
      replyTo: { text: "", attachments: [{ kind: "sticker" }] },
    })
  })

  it("has no topic for a thread of replies in a plain group", () => {
    expect(received({ text: "hi", message_thread_id: 3 })).not.toHaveProperty("threadId")
  })
})
