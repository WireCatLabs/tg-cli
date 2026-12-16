# Discover public chats

Use this page when you look for public channels and groups you are not in yet: groups where people
ask for a designer, channels that post jobs in your city, the chat behind a channel you read. `tg`
finds candidates, ranks them on your computer, and tells you why each one matched. It never joins a
chat and never sends anything. Each result carries the exact command to read or join it, for you to
run when you decide to.

Words this page uses:

- **Candidate**: a public channel or group that matched the topic and that this account is not in.
- **Preview**: the public page `https://t.me/s/<name>` that shows a channel's latest posts to anyone,
  without a login.
- **Recommendation**: a channel that Telegram itself shows as similar to another channel.
- **discovery.db**: the file where `discover` keeps what it found, beside the local store
  ([the local store](archive.md)). It never writes into the store.

## What you can do

| Task | Command |
|---|---|
| Find channels and groups about a topic | `tg personal discover chats "дизайнер" --also "designer,UI/UX"` |
| Rank again what was already found, asking nobody | `tg personal discover chats "дизайнер" --offline` |
| Find posts about a topic in the channels found | `tg personal discover messages "ищу дизайнера"` |
| Also ask Telegram's search over all public posts | `tg personal discover messages "need a designer" --online` |
| Save a topic and see only new posts each day | `tg personal discover searches run --new --online` ([saved searches](#saved-searches-and-a-daily-list)) |
| Read a candidate's recent history | the `read` command in the result, such as `tg personal messages sync --last 100 @name` |
| Join a candidate | the `join` command in the result, such as `tg personal chats join https://t.me/name` |

Write the topic the way people write it in a group's title or a post. Search is by letters, not by
meaning, and it does not translate: add the other languages and spellings with `--also`. Posts are
matched by the beginnings of the words, in any order ([Posts](#posts)).

## Where candidates come from

`discover chats` uses four sources, cheapest first, and records which source found each chat:

1. **Your own chats** (`own_chats`). Links, `@names` and forwarded channels in the messages and chat
   descriptions already in the local store. No request is made. A name counts when it appears in two
   of your chats, or next to the topic: in the same line and at most 100 characters from the name.
   Only counts are kept, never message text. Invite links (`t.me/+…`) from your chats are left out:
   they may lead to private chats.
2. **Telegram's search** (`contacts_search`). Telegram's search by title and username, for the topic
   and for each `--also` word. It finds public chats you are not in, about 20 a word.
3. **Previews** (`web_preview`). The `t.me/s/<name>` page of the best candidates, read without a login:
   the title, the description, the member count, and the latest posts. One page every 2 to 3 seconds,
   at most `--max-pages` (20) a run, and a chat's page is read again only after 7 days.
4. **Recommendations** (`recommendation`, `linked_chat`). For the best channels (`--max-chats`, 5),
   the channels Telegram recommends next to them, and the discussion group linked to each. `--depth 2`
   also asks for the neighbours of the neighbours.

Groups do not show their posts on a preview page, so a group is ranked by its title, description and
the other sources. A person's name is dropped.

A preview page also names other chats: links and `@names` in its posts (`mentioned_on_preview`) and
the channels its posts were forwarded from (`forwarded_on_preview`). The result's `why` names the page.

## Names that may be people

Most bare `@names` are people or bots, not chats. In one run on a real account, 122 `@names` seen on
preview pages were looked up one by one: 31 were channels or groups, 84 were people or bots, and 7
were unknown to Telegram. The lookups, about 3 to 4 seconds apart, brought no wait from Telegram. That
was one run, not a limit.

So a name seen only on a preview page, or only as a bare `@name` in your chats, with no title and no
kind known, is listed after every known chat, with `maybe_person: true` and a line in `why` that says
so. A preview page shows every `@name` as a link, so a link there counts the same. Such a name gets a
preview or a lookup only when nothing better is left. A name that has the topic's word in it is
ranked as usual. In your own chats, a `t.me/<name>` link or a forward counts as a chat.

## Chats only your chats name

Your chats forward and link channels for many reasons. A channel found only there, whose title,
username, description and kept posts do not have the topic's words, is listed after every chat that
has them, with `off_topic: true` and a line in `why` that says so. A preview of it does not change
this, but meaning does: a chat whose title, description and posts are near the topic in meaning
([Chats by meaning](#chats-by-meaning)) is not off the topic. Names that may be people still come last.

## Chats by meaning

When the e5-small model is downloaded (`tg personal models download e5-small`), `discover chats` also
ranks the chats by what they are about, on your computer. A chat's profile is its title, its
description and its 5 newest kept posts; a text posted in more than one chat (an ad pasted around) is
left out of it. A name with no title known has no profile. The order by words and sources and the
order by meaning are joined by reciprocal rank fusion, as for posts ([Ranking by meaning](#ranking-by-meaning)):
`score` is then the joined score and `similarity` the cosine of the profile to the nearest term.

A chat that none of the sources ranked is listed too when its profile is among the 30 nearest and
its cosine is at least 0.85, with "near in meaning to the topic" in `why`. Names that may be people
and chats off the topic still come after the others, whatever their meaning.

On six of the owner's topics, over 2,954 profiles, a blind judge found 102 of the 120 chats in the
joined top 20s on the topic, against 82 by words and sources alone, and 54 of 60 in the top 10s
against 46. Chats named in the owner's chats for other reasons left the top, and groups whose title
uses other forms of the words came in ("Автоматизация в телеграм" for "автоматизация телеграм").
One topic lost a chat in its top 10, and another one in its top 20.

Each profile is embedded once and its vector kept in discovery.db; a profile is embedded again when
its description or posts change. The first run embeds every chat kept so far (about 30 to 60 seconds
for 3,000 chats on a laptop) and says so on stderr. Without the model, the chats are ranked by words
and sources alone: `tg` says so and why, and `--json` adds a `missing` entry for `similarity`.

## Can I post there

Each result has `posting`, read from the chat's own rules, and `posting_rule`, the words that
decided it and where they were found:

- `restricted`: the description or the pinned message forbids ads or self-promotion ("реклама
  запрещена", "без рекламы", "бан за рекламу", "no promo"), or sells them ("реклама только через
  админа", "по вопросам рекламы", a price list). A channel is always `restricted`: only its admins post.
- `allowed`: the rules say so outright ("самопиар разрешен", "пиар по пятницам", "self-promo is welcome").
- `unknown`: the rules say neither. Silence is not permission.

A rule against ads outweighs one that allows something. The words are matched as written, in Russian
and English; read the rules yourself before you post.

The pinned message is read only for groups among the best candidates that `discover chats` asks
Telegram about (`--max-chats`): one more paced call each, counted in the daily cap. It is read
without joining. A group's preview page on t.me has no pinned message, so other groups are judged by
their description alone, and most are `unknown`.

## Reading the results

```text
  1. https://t.me/ux_designers_es  group  1200 members  Дизайнеры Испании
     why: title has "дизайнер", "designer"; Telegram's search finds it for "дизайнер"
     found by: contacts_search, web_preview
     posting: unknown
```

`--json` adds the score, `similarity`, `posting_rule`, the description, the language guess (Cyrillic
or Latin), when the chat was first and last seen, and the `read` and `join` commands. Results come
in pages: `--limit` and `--page`, with a `# more:` line when there are more. Page 2 and later rank
what is kept and ask nobody.

The score adds up, in this order of weight: the topic's words in the title or username, in the
description, in the kept posts; Telegram's search finding it; your chats naming it; being recommended
next to, or linked from, a chat that matched; and a little for size.

## Posts

`discover messages` searches the posts kept from previews, at most 50 per channel and none older than
90 days, and returns each post's `t.me/<name>/<id>` link.

A kept post matches when it has most of the topic's words: both of two words, more than half of three
or more. Words of one or two letters, such as "по" or "a", are left out. Of a longer word only the
first letters are looked for, anywhere in the post's words, so other forms of it count: "чатам" finds
"чаты", "дизайнера" finds "дизайнер". Each
`--also` phrase is matched on its own. The result's `matched` lists the words the post has, and `why`
says how many of the phrase's words that is.

A post that Telegram's post search returned for the topic is always listed, even when it has none of
the words: Telegram already matched it. Telegram's match adds half of what a post with all the words
scores, and `why` says Telegram returned it. These posts are kept apart from the 50 per channel and
for 90 days from the search, however old the post is, so `--page 2` and later runs list them too.

A text posted many times is one result. Posts count as copies when their first 200 characters match,
ignoring case and spacing. The result is the best copy, and `copies` and `copy_chats` say how many
copies there were and in how many chats. A copied text ranks lower: its score is divided by
`1 + log2(copies)`, so an ad posted 92 times ranks below posts seen once. In `discover chats`, a
channel's matching posts are also counted once per text, so a channel that repeats one ad does not
rank as a channel about the topic.

### Ranking by meaning

When the e5-small model is downloaded (`tg personal models download e5-small`), the posts are also
ranked by meaning, on your computer. The two rankings are joined by reciprocal rank fusion: a post
gets `1 / (60 + rank)` from its place by words and the same from its place by meaning, and the list
is ordered by the sum. A post near in meaning that has none of the words is listed too, when it is
among the 100 nearest texts and its cosine to the topic or an `--also` phrase is at least 0.8.
`similarity` is that cosine, and `why` ends with "near in meaning to the topic". For a copied text
the meaning part is divided by `1 + log2(copies)`, as the score by words is.

On six of the owner's lead searches, the joined ranking put 12 different posts from people who need
such a tool into the first ten results, against 8 by words alone, and no search got worse.

Each post is embedded once, the first time a search sees it, and the vector is kept in discovery.db.
The first search after many new posts takes a while (about 25 seconds for 2,000 posts on a laptop)
and says so on stderr. When the model is not downloaded, cannot be opened or fails while embedding,
the posts are ranked by words alone: `tg` says so and why on stderr, and `--json` adds a `missing`
entry for `similarity`. A post found by its words keeps its `similarity`, and `why` says it is near
in meaning only when the cosine is at least 0.8.

`discover chats` ranks the chats by meaning as well ([Chats by meaning](#chats-by-meaning)).

`--online` also asks Telegram's search over all public channels' posts, on page 1 only. It needs
Telegram Premium; without it, `tg` says so and answers from the kept posts. Telegram gives a few
free searches a day. `tg` checks how many are left before every search. After the search it prints
the count Telegram sends back with the results; when Telegram sends none, the line says the count is
from before the search. A search past the free ones costs Telegram Stars: `tg` then only reports the
price, and runs it only with `--allow-stars <max>` when the price is at most that, and then prints
what it cost. An agent over MCP can never spend Stars.

Telegram's documentation says that the next pages of a search never use a free search
([search](https://core.telegram.org/api/search)). So a free search reads up to 3 pages of 50 posts,
and stops early when a page brings no new text. A paid search reads one page only: the documentation
does not say whether a next page must carry the price again.

If t.me answers a preview with an error, that one chat is skipped. If t.me asks to slow down or
redirects elsewhere, the previews stop for this run, and Telegram's own steps go on.

## Saved searches and a daily list

Posts about a need age in days. To see each morning only what is new, save the topics once and run
them together:

```sh
tg personal discover searches create need-designer "ищу дизайнера" --also "need a designer"
tg personal discover searches list
tg personal discover searches run --new --online
tg personal discover searches delete need-designer
```

`discover searches run` ranks the kept posts for each saved topic, as `discover messages` does, and
lists at most `--limit` (10) posts a search, only those posted since `--since-time` (`7d` by default;
an ISO 8601 time, or `36h`, `7d` ago). A post two searches find is listed once, with both names in
`searches`. Name one saved search to run only that one.

`--new` lists only posts that no earlier `--new` run listed, and records the ones it lists. The same
text posted in another chat counts as listed too, so a reposted ad comes once. Texts shorter than 20
characters count only for their own post. This is the flag for a scheduled run. Without `--new`
every match is listed, and `new` is true for a post no earlier `--new` run listed. Listed posts are
remembered for 180 days, per account, in discovery.db.

`--online` also asks Telegram's post search, free searches only: a run never spends Stars. It asks for
at most `--max-searches` (5) saved searches a run, the ones asked longest ago first, so with about ten
free searches a day the topics take turns. A search saved again with `--replace` keeps its place in
that order. Each search reads `--max-pages` pages of 50 posts (1, at most 3), and each page is one
call. The run stops asking when the free searches run out before every search had its turn, or when
Telegram asks to wait, and says so in `missing`. The kept posts still answer. A later page that fails
costs only that search's later pages, with a line on stderr.

## Pace and waits

`discover` makes few requests and spaces them. Two settings of the profile control it
([configuration reference](configuration-reference.md)):

- `discover_pace`: seconds between two calls to Telegram, 3 by default, give or take a quarter.
  `tg personal config set discover_pace 5`
- `discover_daily_cap`: the most calls in a day, 200 by default; `0` means no cap.

Previews have their own pace of about one page every 2.5 seconds.

When Telegram asks to wait up to a minute, `tg` waits once and goes on. A longer wait stops the run:
the results found so far are shown, with a line that says when to try again. The wait is kept under
`flood` ([limits and waits](limits.md)), so the next run uses only your own chats until it is over.
`discover` never switches accounts and never uses a proxy of its own.

## What it does not do

- It does not join, read history through your account, or send anything.
- It does not crawl all of Telegram or use a paid catalogue.
- It does not translate the topic. Add the words in other languages with `--also`.
- It does not ask Telegram by meaning. Meaning ranks what the sources found; a chat no source found
  stays unknown.
- It does not join a chat to read its rules.
