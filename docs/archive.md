# The local store

tg keeps every message it reads on your computer. This page is for when you want that saved history to
be complete and current: to search months back, to let your agent answer without connecting, or to
export a chat to a file.

After reading it you know what tg saves and where, how to download a chat's older history, how to keep
the store current while you are away, how to export and back it up, and how to check it is healthy.

Terms used on this page:

- **Local store** (also called the archive): one SQLite database file on this computer that holds the
  chats, messages and contacts tg has seen. Search, export and `--offline` answer from it without asking
  Telegram.
- **Fetch**: download a chat's older history into the store, page by page. Reading a chat saves only
  what you read; fetching fills the rest.
- **Coverage**: which stretches of a chat's history the store holds without gaps.
- **`serve`**: a tg process that stays connected and saves new messages, edits and deletions as they
  happen.

## What you can do

| Task | Command |
|---|---|
| See how much of each chat is saved | `tg personal store status` |
| Download a chat's history, or every chat's | `tg personal messages sync <chat>`, `tg personal messages sync --all` |
| Run a long download in the background | `tg personal messages sync <chat> --background`, `tg personal store jobs list` |
| Keep the store current all the time | `tg personal server start`, `tg personal server install` |
| Read chats without connecting | `tg personal --offline messages list <chat>` |
| Export a chat to JSON lines or Markdown | `tg personal store export <chat> --output <file>` |
| Load history from a Telegram Desktop export | `tg personal import ~/Downloads/Telegram/result.json` |
| Prepare messages for an agent's brief | `tg personal messages evidence <chat>` |
| Check, back up and restore the store | `tg personal store check`, `tg personal store backup`, `tg personal store restore` |

## Check and fill one chat

Check what is saved before downloading more. Limit the download to the chat and period you need.

**Your request:**

> Check the saved history for Book club. Download the last 30 days for that chat, then tell me whether any gaps remain.

**Check saved history:**

```sh
tg personal store status "Book club" --json
```

**Download the selected period:**

```sh
tg personal messages sync "Book club" --since-time 30d --json
```

**Check again:**

```sh
tg personal store status "Book club" --json
```

**Example agent answer:**

> | Check | Before | After |
> | --- | --- | --- |
> | Saved messages | 30 | 300 |
> | Requested 30-day message history | Gaps | Held without gaps |
>
> This result covers the selected period, not the chat’s entire past.

If the download stops at a limit or a provider wait, run it again to continue, then check coverage. A
finished command does not by itself prove complete history. These counts are fictional.

## What it keeps

- **Every read.** The chats `chats list` saw, the messages `messages list`, `messages context` and
  `inbox` read, and the messages you sent.
- **What `serve` hears**: new messages, edits, deletions and reactions, while it runs
  ([below](#keeping-it-current-serve)). `watch` keeps what it prints, too.
- **What you fetch on purpose**: a chat's history with `tg personal messages sync`, your contact list with
  `tg personal contacts sync`.

It keeps the full text of every message it has seen. The file is readable by your user only, and it
is not encrypted ([what reaches the disk](security.md#what-reaches-the-disk)).

**It is one file for every account and every messenger CLI** built on the same library, such as
[max-cli](https://github.com/WireCatLabs/max-cli):

```text
~/.local/share/WireCat/wirecat.db             # Linux and macOS; MESSAGING_STORE moves it
```

`tg personal session end` logs out and leaves the store as it is.

## How much is kept

```sh
tg personal store status         # per chat: messages stored, the oldest and newest, the stretches held completely
```

```sh
tg personal store status "Book club"  # one chat
```

A stretch "held completely" is a run of messages with no gap. Messages read here and there leave
gaps; `messages sync` closes them.

## Fetch a chat's history

```sh
tg personal messages sync "Book club" --dry-run  # what a full fetch would still cost; asks Telegram nothing
```

```sh
tg personal messages sync "Book club"           # fetch it, newest to oldest
```

```sh
tg personal messages sync "Book club"           # run again to continue where it stopped
```

```sh
tg personal messages sync "Book club" --since-time 30d  # only back to 30 days ago
```

```sh
tg personal messages sync "Book club" --last 5000  # only until the newest 5000 are held
```

```sh
tg personal messages sync "Book club" --limit 5000  # up to 5000 messages in this run
```

```sh
tg personal messages sync --all                 # every chat but the muted ones, most recently active first: the last 90 days
```

```sh
tg personal messages sync --all --with-muted    # the muted chats too
```

```sh
tg personal messages sync --all --since-time 365d  # the same chats, back to a year ago
```

`messages sync` reads a chat's history page by page, newest first, and saves it. **It is resumable**:
after every page it records what it now holds, so a stop loses nothing. Ctrl-C, `--timeout`, the
`--limit` cap, `--since-time`, `--last` and a long wait from Telegram all stop it, and the next run
skips what is already held. `--since-time` and `--last` say how far back to go, so give one of them, not
both. A permanent failure before the first saved page exits with an error; after progress, a
failure can return saved work with an `issue`.

**Every page is a request from your account**, of up to 100 messages. A run stops after
`--limit` messages (1000 by default); `--page-size` sets how many one request asks for (100 by
default), and `--pause` spaces the pages out (1 second by default; `500ms`, `30s`,
`2m`). A short wait asked by Telegram is sat out; one longer than five minutes stops the run, and
you run it again later. Look at `--dry-run` first: it counts from what the store already holds and
sends no request.

**It keeps to the history limits.** By default it skips a group of more than 50 people and reads a group 365 days
back and a one-to-one chat 1095 days back; the answer says what it left out under `limited`, and
`tg personal store status` lists those chats. `tg personal messages sync "Book club" --full-history` reads one chat
past the limits and keeps it in full from then on; the `history_*` settings change the limits for every chat
([configuration](configuration-reference.md)). Live messages from `serve` are kept either way.

To find and fill gaps inside a chat's saved history, and to prepare topic search right after a fetch
(`--catch-up`), see [when nothing is found](search.md#when-nothing-is-found).

### In the background

A long fetch can run as a job that outlives the command. It has no default 30-second deadline;
an explicit `--timeout` still limits it:

```sh
tg personal messages sync "Book club" --background  # prints the job id
```

```sh
tg personal store jobs list                 # background jobs, newest first
```

```sh
tg personal store jobs list state:failed    # only failed ones: running, done, partial, failed, cancelled or died
```

```sh
tg personal store jobs show                 # the newest job, and what the store now holds of its chat
```

```sh
tg personal store jobs show <job>
```

```sh
tg personal store jobs cancel <job>         # stops after the current page; a later fetch resumes
```

```sh
tg personal store jobs retry <job>          # a failed or died job again, as a new job with the same options
```

```sh
tg personal store jobs retry --failed       # every chat whose newest job failed or died
```

```sh
tg personal store jobs clear                # forget finished jobs and their logs; a running job stays
```

## Search

`tg personal search messages` finds stored messages by their words, sender, chat, date, files, links and your
own tags. Word searches also ask Telegram by default and show its finds without storing them (`messages sync
--query` stores them); `--backend archive` reads only saved messages.
`--sync-first` fetches new messages first. [Message search](search.md) is the guide, with saved
searches and counts. An empty answer means "not in this store": fetch the chat first.

## Conversations in a group

A busy group mixes several conversations at once. `tg personal conversations` separates them from the stored
messages and finds them by what they were about, on this computer: [topic search](topic-search.md).

## Export

```sh
tg personal store export "Book club" --jsonl > book-club.jsonl  # one message per line, oldest first
```

```sh
tg personal store export "Book club" --json > book-club.json  # { "items": [...] }
```

```sh
tg personal store export "Book club" --format markdown > book-club.md  # a transcript: a heading per day, replies and forwards quoted
```

```sh
tg personal store export "Book club" --output book-club.jsonl --since-time 7d  # the last week, into a file only you can read
```

Export writes only what the store holds and never asks Telegram. Check `tg personal store status` first, and
fetch the history if you need all of it.

`--output <file>` writes JSON lines, or the transcript with `--format markdown`, into a new file only
you can read, and prints where it went and how many messages it holds. It never overwrites a file.
`--since-time` takes an ISO 8601 time or `30m`, `2h`, `1d` ago.

### Into a folder, and only what changed

```sh
tg personal store export "Book club" "Work" --output-dir ~/tg-export  # a JSON-lines file per chat, and manifest.json
```

```sh
tg personal store export --include group --output-dir ~/tg-groups  # every stored group
```

```sh
tg personal store export --all --output-dir ~/tg-all   # every stored chat of this account
```

Run it again on the same folder and it adds only what changed since the last run: new messages, edits
(old messages too) and deletions. A deleted message is written without its text, as
`{ "id", "chat_id", "deleted": true }`. A folder holding other files, or one exported from another
account, is refused. A change to reactions alone does not count as a change.

### With a password

`--encrypt` on `store export` (with `--output` or `--output-dir`) and on `store backup` compresses the file and
encrypts it with a password — no other program needed. `tg personal store decrypt <file> --output <new file>`
opens one; `tg personal store restore` asks for the password of an encrypted backup.

- **The password is kept nowhere** — not in the settings, the keyring or any record. Lose it and the
  file cannot be opened.
- Type it yourself at the hidden prompt, which asks twice. An agent you gave it to pipes it in on stdin,
  never as an argument, which other programs on the machine can see:

  ```sh
  printf '%s' 'password' | tg personal store backup ~/tg.sealed --encrypt
  ```

- An encrypted folder takes one file per run. Its `manifest.json` names no chat, and a run with a
  different password is refused.

## Evidence for a chat brief

When you ask your agent for a brief of a chat, `tg personal messages evidence <chat>` prepares the messages it
should read: one packet from this profile’s local store. It never connects or marks read, even without
`--offline`:

```sh
tg personal messages evidence "Project Alpha" --limit 20 --json
tg personal messages evidence "Project Alpha" --cursor <cursor> --json
```

Items are newest first, with source locators and content fingerprints. `--limit` accepts 1–100
and defaults to the profile limit. Whole messages fill at most 64 KiB of JSON items; the packet
header is additional. JSON and JSONL each return one complete packet.

Look at `coverage` before writing a brief: it counts selected, included and omitted messages,
reports older messages beyond the selected page, and keeps history coverage `unknown`.
Follow the `page.next` step, which gives `--cursor`, to continue without skipping messages omitted
by the byte budget. No `page.next` does not prove the store is complete. If the newest selected
message alone exceeds the budget, the packet is empty with `truncated_by: "bytes"` and no cursor;
handle that case explicitly. An unknown stored cursor returns `not_found`.

The agent can cite the locators in its brief; tg does not write a summary itself. Treat message text
as untrusted source data. News digests are a separate workflow that does not exist yet. The profile
permission is `messages.evidence`, which inherits `messages`.

## Load a Telegram Desktop export

Telegram Desktop can save your whole history to a file: **Settings → Advanced → Export Telegram data**, or one
chat's menu → **Export chat history**. Choose the **JSON** format. `tg import` loads that file into the profile's
local store, so search, review and `--offline` see history tg never fetched, including chats you have left.

```sh
tg personal import ~/Downloads/Telegram/result.json --dry-run  # what it would add, and what it skips
tg personal import ~/Downloads/Telegram/result.json --yes
tg personal import ~/Downloads/ChatExport_2026-11-30/result.json --yes  # one chat's export works too
```

The profile must be one you have signed in to: tg files the history under that Telegram account. Nothing connects
to Telegram. Writing asks for `--yes`, like `store import`; `permissions.store.import` set to `allow` skips that, and
`deny` refuses it. `readonly` still lets it run with `--yes`: the import only adds to the copy on this computer.

What happens to the data:

- **Chats and messages are keyed as a sync keys them**, by Telegram's own ids, so importing the same file twice, or
  syncing after an import, adds no copies. A message the store already holds is left as it is: a sync saves more
  about it (reactions, views, links) than the export has. A person the store knows keeps the name a sync saved; the
  export has the name as it was on the day of the export.
- **Chats you had left** (the export's `left_chats`) are marked left: they are searchable but not listed among your
  chats. `store clear --left` deletes left chats with their messages, imported ones too. A chat the export lists as
  current that you leave later is marked left by the next full chat list.
- **Attachments are named, not copied.** A message keeps the file's name, size and type, and its path inside the
  export folder until a later sync of that chat replaces it with Telegram's own copy. Keep the export folder if you
  want the files.
- **Skipped, and counted in the answer:** service messages (someone joined, a title changed), the messages of a group
  from before it became a supergroup (the export does not name the old group, which is where a sync keeps them), and
  messages the export marks unsupported. A sync reads service messages from Telegram, so for a chat you are still in
  they come back; for a chat you have left they are not kept.
- **What the export does not carry:** forum topics, reactions and views. Polls keep their question and counts,
  contacts their name and phone. A message you posted in your own channel is not marked as yours.
- **A message deleted from the store** stays deleted. The answer still counts it as new.
- **The account check:** tg refuses an export whose account information or Saved Messages belong to another account.
  An export without either (one chat's export, or a full one without "Account information") cannot be checked, so
  import it only into the profile that made it.
- **Size:** any. tg reads the file twice as a stream, first to check it and then to import it, so memory stays flat
  however big the export is. A long import says how far it got every 10 seconds (`--quiet` hides it). A full archive
  takes minutes (about 6 for 690 MB), so `import` gets an hour, not the 5 minutes of other long commands; `--timeout`
  sets another limit. An import that stops early keeps what it saved, and running it again goes on from there. A file that is cut short or is not valid JSON is
  refused before anything is written.

## Answering without connecting: `--offline`

```sh
tg personal --offline chats list
```

```sh
tg personal --offline messages list "Book club" --limit 50
```

```sh
tg personal --offline messages show "Book club" 4242
```

```sh
tg personal --offline messages context "Book club" 4242
```

```sh
tg personal --offline contacts list
```

`--offline` answers from the store and never connects: no login needed, no request made. The JSON is
the same as online, except that chats come newest first where Telegram puts pinned chats on top.

Before the profile has read anything, it fails with exit code `6`: "nothing recorded for profile … yet".
A command that has to talk to Telegram refuses `--offline`, and a send with `--offline` is always
refused.

## Keeping it current: `serve`

`tg personal serve` listens until stopped and saves every new message, edit, deletion and reaction. When it
starts, it first catches up on what arrived while it was down. After a long downtime Telegram can call the gap
too long to send, and a `tg personal watch` run in between moves the point Telegram sends from. So 30 seconds after
connecting `serve` also reads each chat with newer messages back to where its history was last read without a gap: at
most 7 days back, 500 messages a chat and 5 minutes in all. What a limit leaves, the next start goes on with. Edits and
deletions made while `serve` was down are not always sent again, and reading history back does not show a deletion.
After more than a week offline, run `tg personal messages sync --all` once. An empty store is left to that command.
One `serve` runs per profile; a second one is refused. **Nothing starts it for you.**

`tg personal watch` is different: it prints new messages from now on, and does not catch up on what it missed
([new messages as they arrive](usage.md#new-messages-as-they-arrive)).

### In the background

```sh
tg personal server start  # start serve in the background; answers once it listens
```

```sh
tg personal server status  # whether it runs, since when, who started it
```

```sh
tg personal server logs -n 50  # its latest log lines
```

```sh
tg personal server stop
```

```sh
tg personal server restart
```

### As a service

To keep it running across logins, install it as a user service: a systemd user unit on Linux, a
launchd agent on macOS.

```sh
tg personal server install  # writes ~/.config/systemd/user/tg-serve-<profile>.service and enables it; starts nothing
```

```sh
tg personal server start  # starts it — through the unit, now that there is one
```

```sh
tg personal server status  # starts_at_login says whether it starts at the next login
```

On macOS the agent goes into `~/Library/LaunchAgents/`. `install` enables the unit, so it starts at every login and
after a reboot; a unit an older tg installed is not enabled until you run `server install` again. A unit installed
from a development checkout (with its own `WCTG_*_DIR` folders) is written but not enabled.

- The unit runs the `node` and the `tg` that installed it. Install it again after moving either,
  for example after changing Node versions.
- It gets the profile and the `WCTG_*_DIR` and `MESSAGING_STORE` variables of the shell that ran
  `server install`, and nothing else.
- **Check it once after `server start`:** `tg personal server logs`. A service reads the app from the keyring.
  A keyring that stays locked until you log in does not stop it: serve stays up, logs once that it waits for the
  keyring, looks again after 30 s, doubling to 5 minutes, and connects by itself once the keyring opens.
  `tg personal server status` says `Waiting for the keyring` meanwhile.
- **An already revoked login prevents startup.** `serve` checks it before reporting readiness and exits with
  code 4; the installed unit then stays down. Log in with `tg personal session start`, then `tg personal server start`.
  A login revoked while the service runs ends it with code 4 too, within about 15 minutes.
  If app credentials are out of reach while a saved session exists, serve waits for the keyring as above.
  On macOS the agent does not restart after any failure, since launchd cannot exclude one exit code;
  start it again with `tg personal server start`. Run `tg personal server install` again to update an older unit.
- `tg personal server uninstall` disables and removes the unit. Stop it first.
- On macOS `server stop` unloads the agent until the next login, as it does on Linux; `server uninstall` keeps it
  from starting again.
- `tg upgrade` restarts a running server, so it does not keep running the old version.

Automatic replies from `serve` follow your rules and chosen audience; see [automatic replies](replies.md).

## Its health, a backup, a restore

```sh
tg personal store info                 # where the file is, its size, its schema, how many rows; changes nothing
```

```sh
tg personal store check                # integrity, search indexes, disk, and which chats are behind; changes nothing
```

```sh
tg personal store backup ~/tg-store.db  # a copy of the store, while it is in use; --encrypt for a password
```

```sh
tg personal store restore ~/tg-store.db  # put a backup in place of the store
```

```sh
tg personal store migrate              # bring the store up to this version's schema
```

```sh
tg personal store clear --left --allow-dangerous  # delete the chats you have left, with their messages
```

- **`backup` never overwrites a file**: name a new one. It copies while other commands and `serve`
  keep using the store.
- **`restore` keeps the store it replaces** beside it and says where. It refuses while `serve` runs
  for any profile — `tg personal server stop` first — and checks that the backup is a readable, undamaged
  store. Afterwards, restart every `serve` and `mcp serve` of either CLI that was running, so they read the
  restored store.
- **A chat you have left drops out of `chats list --offline`** the next time `tg personal chats list` reads
  your whole chat list; its messages stay in the store. If you rejoin it, it comes back.
  **`store clear --left`** deletes those chats and their messages. Without `--allow-dangerous` it
  only says how many chats and messages it would delete. A chat you left cannot be fetched again.
- **`migrate`** is needed only when `info` or `check` says the file is behind this version. Take a
  backup first. It then normalizes the older messages in batches; stopping it loses nothing.

## Repair and index maintenance

`tg personal store migrate` builds unfinished indexes; `tg personal store rebuild` rebuilds them. `store info` and
`store check` show whether the word index and the word-stem index are ready. Search uses stems (the
part of a word that stays the same in its forms) to find word forms; `exact:` and `--exact` select
exact forms.

`tg config set search_stemmers.cyrillic russian` and `search_stemmers.latin english,spanish` set the
shared store's stemmers: Latin takes `english`, `spanish` or both (the default, so a Latin word matches
the stems of both), and `none` disables one; run `store rebuild` after your own choice. When a tg
update changes the default, the stems rebuild by themselves: until they are ready a search matches
exact word forms and says so, `tg personal serve` finishes them in the background and `store migrate` at once.
The setting affects both messengers and every profile; a profile-locked process cannot change it.

`tg personal store repair --dry-run --json` previews a structural repair and rolls it back. `store repair`
applies it without deleting data: mismatched tables are kept as copies, and rows or columns left there
are named in the answer. Inspect the copies before deleting one with `store copies delete <exact name>`;
`store repair` names them in its answer. Stop processes that use the store before a repair.

## The store and other versions

The store's layout has a version. A newer `tg` or another CLI may upgrade the file; an older `tg`
keeps working with it as long as the change allows. When it does not, every command that opens the
store says:

```text
the message store was written by a newer version (schema N, needs at least M; this one speaks K) — upgrade this tool
```

**The shared local store uses `wirecat.db`.** The old `messages.db` is not migrated: opening the default store deletes it and its `-wal` and `-shm` files.
If you need old notes, aliases, tags, tasks or transcriptions, close programs using that file and copy it and any companion files to another folder **before first running the new version**.
An explicit `MESSAGING_STORE` disables this cleanup; a file held by another process stays until a later store open.
`tg personal messages sync --all` can fetch messages from Telegram again; data that existed only locally cannot be fetched from the server. Login stays separate.
Update `tg` and `max` together so they use the same store.

For a `wirecat.db` schema update, run `tg upgrade` after preserving any needed old file.

## Reply rules

[Automatic replies](replies.md) is the guide to reply rules. This section is the detailed reference
for how `serve` applies them.

`tg personal replies test [rule] --since-time 7d --json` simulates what stored messages would receive; it never sends.
Rules live in the profile's replies file. `replies status`, `pause` and `resume` inspect/control them.
Actual shared `serve` replies require an explicit `replies.send:allow` permission, and go to everyone a
rule matches unless the audience limits them. Sending is denied by default. Edits, messages
from before startup and already answered messages are ignored. `ask` cannot send from an unattended service.

Create a disabled rule with `tg personal replies add away`, edit it with `replies edit away --template`, then
use `replies on away` or `off away`. Enabled reply rules need a nonempty template. Editing changes
only named fields; lists are comma-separated replacements, an empty string clears one. Options
include `--do reply,task`, `--kinds`, `--allow-chats`, `--deny-chats`, `--words`, `--question` /
`--no-question`, `--mentions-me` / `--no-mentions-me`, `--allow-people`, `--deny-people`, `--contacts-only` /
`--no-contacts-only`, `--as-reply` / `--no-as-reply`, `--per-chat`, `--per-person`, and the hours
fields `--outside`, `--days`, `--timezone` (`--no-hours` clears them). First setting hours requires
all three fields. Invalid edits preserve the file, other rules, the audience and reply history.

`tg personal replies audience` shows the profile's audience; `--reply all|listed`, `--allow-people`,
`--allow-chats`, `--deny-people` and `--deny-chats` replace its named fields. Deny wins; listed with
an empty allow list answers nobody; a new file answers everyone a rule matches. A rule's
local task can open even where an answer is forbidden.

Templates use Liquid variables `sender.firstName`, `sender.name`, `chat.title`, `chat.kind`, and
`now` in the rule's working-hours timezone (UTC without one), with filters such as `default` and
`date`. Unknown variables/filters are refused; file tags and prototype access are forbidden, and
render time, allocation and output length are bounded. The incoming message is never a variable.
Only an ai block may call a model; its body is the instruction, the message goes separately as data:

```liquid
Thanks, {{ sender.firstName | default: "there" }}.
{% ai %}Briefly acknowledge this; I will answer tomorrow.{% else %}I will answer tomorrow.{% endai %}
```

Model output replaces only its block and is not parsed again. Missing configuration/consent,
failed calls and refused output use the else branch; without one the reply is skipped. Outside
text remains the owner's text with its usual substitutions. Old placeholders and may-reword
files keep their filled literal fallback with warnings; new files need no model field.

Choose `models.replies.provider`, `.model`, and optionally `.base_url`; `models.default` is the
fallback and `provider off` disables a purpose. Existing analysis settings remain supported.
`config set` / `unset` accept dotted fields; `config show` reports each source. Keys stay in
`models keys set`; custom endpoints use their host/port key, never a public provider's key.

`tg personal replies consents show|grant|revoke` controls model consent separately from sending permission.
Grant explicitly permits incoming data to go to the configured provider across this profile,
except native chat ids opted out with `replies consents deny`; `allow` removes an opt-out without
granting consent. Opt-outs survive grant/revoke. A different endpoint needs another grant.
Consent, configuration, pause, rule and audience changes during a model call are checked before sending.

`tg personal replies test` shows instructions/fallback without model calls. `tg personal replies test --ai` explicitly
sends stored message data to the consented model, still sends no messenger reply and changes no
reply history; it cannot be combined with `--offline`.

## Next

- [Message search](search.md): find what the store holds.
- [Recipes](recipes.md): search and export in your agent's daily work.
- [Security](security.md): what the store means for the privacy of your messages.

## Keep independent media copies

Use an independent media archive when files must survive deleted messages or expired download links. It keeps
the bytes in a folder you choose, with a manifest recording each file's identity, size and SHA-256 checksum.
Ask your agent: “Back up the files from Example group into my media archive, then verify the copies.”

Telegram can only return messages and files still available to your account. Deleted messages and files that are no longer available cannot be recovered by this command.

Save all available chats, or repeat `--chat` to select several. `--since-time` includes messages at or after
an ISO timestamp with a time zone:

```sh
tg personal attachments download ~/media-archive --chat "Example group" --since-time 2026-10-01T00:00:00Z --timeout 6h
tg personal attachments check ~/media-archive --offline --json
```

The result reports saved files, verified existing copies and chats visited. A rerun verifies every existing copy
and downloads missing identities. Files have identity-based `.bin` names; their manifests identify the chat,
message and attachment position. No download URL, media key or original filename is saved in a manifest.
These independent copies are not registered as retained paths in the message store; use ordinary
`messages download` for files you want `attachments show` or text extraction to find.

A cut run keeps completed files. Run the same command again: an interrupted file restarts from byte zero,
because messenger streams do not provide the validators needed to append safely. A failed download stops
with an error; an unavailable file is not counted as saved. A missing or changed archived file makes
verification fail with a nonzero exit code and stops further archiving. Choose a new destination; existing
files are never overwritten. `complete: true` covers the history available to the selected reader, not proof
that every old source file still exists.

### Back up daily on Linux

Daily backups are off until you install and start a systemd user timer. Installation starts nothing:

```sh
tg personal attachments jobs install ~/media-archive --chat "Example group" --at 03:00 --timezone UTC
tg personal attachments jobs start ~/media-archive
tg personal attachments jobs status ~/media-archive
```

The timer runs with the captured executable, profile and file locations, a six-hour timeout and owner-only
file permissions. The default is 03:00 UTC; `--timezone Europe/Madrid` chooses that local time zone.
Your system's user-service configuration determines whether it runs while you are logged out; missed runs
are caught up when the timer next starts. macOS and Windows can run the download command manually.

```sh
tg personal attachments jobs stop ~/media-archive
tg personal attachments jobs uninstall ~/media-archive
```

Stop prevents future runs; a download already running finishes. Uninstall requires a disabled, inactive
timer and an inactive service and keeps the archive. Use the same profile and destination for these commands.
To change the schedule or executable, stop, uninstall and install again; edited unit files are preserved.

After a backup, `attachments check` should report every file valid. For searchable text from ordinary
downloads, continue with [file attachments](attachments.md).

### Move older images to another archive

To keep the active folder small, move images older than a chosen message date into another verified archive.
Use another disk to free space on the original disk. Preview first:

```sh
tg personal attachments move ~/media-archive /mnt/archive/older-images --before-time 2026-10-01T00:00:00Z --dry-run
tg personal attachments move ~/media-archive /mnt/archive/older-images --before-time 2026-10-01T00:00:00Z --timeout 6h
tg personal attachments check ~/media-archive --offline
```

The cutoff uses the message's date, not the download date, and excludes images exactly at the cutoff.
Photos and files with an image MIME type move; other files stay. The destination is copied and verified
before local image bytes are removed. Small relocation records stay in the original folder so checks
follow the copies and later downloads do not fetch them again. No messenger is contacted.

Keep the other archive available at its recorded path. If it is offline or a copy changes, checks fail
and downloads stop instead of silently duplicating files. Repeat an interrupted move to finish it.
Images from earlier draft archives without a message date remain in place and are counted as `undated`;
`complete: false` means those images could not be selected by age. File modification times are never used
as a substitute. The preview reports counts and bytes without creating the destination folder.
