# Live chat

An optional part of the dashboard, only partly built. It is in no release yet.

**You cannot chat yet.** The site can store and check messages, and a program on the Mac can answer them. Still to come are the chat on the page, whatever writes the file that names the conversation to answer from (`conversation`, below), and the installing. This page says what there is and how it is switched on.

The notes you can write on an item today are a different thing, and work as before.

## What is built

The site can:

- take a message you signed, check the signature, and store it;
- hand the waiting messages to a program on the Mac, and store its reply;
- keep a reply's card: words it offers to pass on, which only you can send, or a question of yours to answer;
- give a chat back to you, the owner, and to no other reader;
- open a live line for your phone and one for your Mac, through which a reply's words pass while they are written.

The program on the Mac can:

- take a waiting message from the site and check its signature again;
- answer it with a short-lived copy of the long conversation your project's lead works in. The copy knows what that conversation knows. It may read files and cannot change anything, and the conversation itself is not touched;
- send the reply's words to the site while they are written, then store the whole reply, with a card where the reply offers one.

## Switching it on, on the Mac

The chat is part of the program that keeps your lists built, started with the machine's list:

```
node mac/keeper.ts --list <absolute path of the machine's list>
```

Run it from a clone of this repository. **`wideawake keeper`, the installed command, has no chat.** It builds the list as before.

The machine's list is a text file you write, one `key=value` on each line:

```
format=1
user=owner
rules_page=/path/to/rules.md
managed_settings=/path/to/managed-settings.json
project.<id>.repo=/path/to/shop
project.<id>.spool=/path/to/wideawake/shop
project.<id>.site=dashboard.example.com
```

The chat uses the three `project` lines, which are there for each project. Write the project's id in the place of `<id>`, for example `shop`. The program insists on the form of the whole file, and refuses to start with `machine list refused` where a line is unknown, stands twice or has no value. It does the same where the file is a link, belongs to somebody other than you or the system, or can be written by others: `chmod 644` puts the last right.

Each project has a data folder: the folder `spool` inside the one the machine's list gives as `project.<id>.spool`. The chat of a project is on while the file `live` there says on. To switch it off, remove the file or write `off` in it. The program looks at its files every 10 seconds, so neither takes a restart. With no `live` anywhere the program does what it did before, and says nothing about chat.

Anything on your Mac that runs as you can write these files. That is why none of them gives a right: a line the program does not know means off, or nothing.

**Only messages written after the first start count.** The first time a project's chat is on, the program begins its record of what it has done, `live-record` in the data folder. A message signed before that is refused as old, and so is one that is more than a week old when the program reads it.

### `live`

```
on
models model-a model-b
efforts low high
cold-starts 5
```

`on` is needed. `models` and `efforts` are the names a message may ask for; without such a line there is nothing to choose. `cold-starts` lowers the day's limit on new chats, from 0 to 20. A line of any other form switches the chat off, and the log says so with one word: `live is off: line`.

### `conversation`

Names the conversation to answer from. **Nothing writes this file yet.**

```
session 00000000-0000-0000-0000-000000000000
folder /path/to/shop
model model-a
```

`session` is the conversation's id. `folder` is the folder it works in: your repository's folder, or a git worktree of it, and no other. While the file is missing or wrong, no message is answered, and the log says so once.

`model` may be left out, and it chooses nothing. A copy answers with the model that gave the conversation's last reply, unless your message asks for another. When the line changes, a copy that is quiet is ended, so that the next message gets a fresh one.

### `keep-out`

Subjects a reply should not speak of, one on each line. The file is optional. At most 20 lines are used, each cut at 120 characters.

```
salaries
the sale of the company
```

**It is a request to the copy, not a wall.** A copy can still repeat what is listed.

Where the file is there and cannot be read, because it is a link, is longer than 16 KB or may not be opened, no message is answered until it can, and the log says so once.

## What a project must supply

- **An adapter with `certificates`** ([what it must supply](#what-your-projects-adapter-must-supply)). The program looks for it at `adapters/<id>/index.ts` in the clone it is started from. Where `WIDEAWAKE_ADAPTERS` names another folder, by its whole path, it looks for `<id>/index.ts` there.
- **A site** in the machine's list: `project.<id>.site=dashboard.example.com`, the bare name. The site must know the project by the same id, in its list of projects ([the site's settings](#the-sites-settings)).
- **The Mac's key for the site** in your login keychain, the same two items a courier with a `list=` line uses: `wideawake-mac-id.<id>` and `wideawake-mac-secret.<id>`, each with the account `mac`. `mac/keychain-prompt --project <id> --list <path>` asks for both and stores them, in a Terminal window that no session drives; `<path>` is the machine's list above. [Answering, step 3](answering.md#3-give-the-mac-its-token-account) has how to make the key and what the command says. Without `--project` it stores two items whose names have no id at the end, and the chat does not read those.
- **A full clone** of the repository, not a shallow one, and **git 2.38 or newer**.
- **The model's program**, signed in: `~/.local/bin/claude`, or the absolute path in `WIDEAWAKE_PROGRAM`. The program refuses to start where that is set and is not absolute. Before the first copy, and again when the model's program changes, the chat tries it against a made-up answerer. Where it does not hold its rules, no copy starts.

Without a site, or without `certificates`, the project has no chat, and the log says so once. Its list is built as before.

## The limits you meet

| Limit | What happens |
|---|---|
| Three copies at once, over all projects | A further message waits. A copy quiet for a minute gives way |
| A copy quiet for 5 minutes | It is ended. The next message starts a new one |
| 200 replies a day for each project. One that was stopped, ran out of time or lost its copy counts too | No further reply until the next day |
| 20 new chats a day that cost a fresh start, for each project (`cold-starts`) | A message that would need one gets one line: chats rest until tomorrow |
| A copy says nothing for 3 minutes, or a reply takes 10 | The reply is ended |
| A very long reply | It is cut, and says so |
| The model's program refuses, for example at a usage limit | Chat rests, then tries again |
| The project's git setting `core.fsmonitor` is on | No copy is started, and messages wait. The log says `fsmonitor` |
| Looking through the conversation's folder takes longer than 10 seconds | No copy is started, and messages wait. The log says `look too long` |
| A file is made after a copy began | That copy can read it until it ends, unless it is in a folder that is refused already |
| A part of a project's chat fails | That project's chat is closed and begun again after 5 minutes. The other chats and the lists go on |
| A copy is seen with a tool it may not have, or using one | Every project's copies are ended, and none is started until you start the program again |

A day is the day in your project's time zone.

**Two things have no limit of their own.** Within the ten minutes of a reply, nothing counts how often the copy looks something up and asks the model again. And nothing limits how long the conversation is that is copied: the longer it is, the more a fresh start costs.

**What a fresh start costs.** Measured with a made-up conversation of one sentence: the first message was 55,000 tokens, 0.41 dollars at list prices. A second copy right after it found almost all of that in the model's cache, for 0.01 dollars. The cache keeps for an hour after its last use, and for five minutes only once your plan's included usage is spent. That is the least: your conversation comes on top, and a long one costs several times as much. On a subscription it is use of your allowance, not a bill.

When the program is stopped it closes the chats first, for at most 5 seconds. A second signal stops it at once.

## Starting it as a job

A job that starts the program at login, in every account of the Mac, uses an entry of its own:

```
node mac/keeper-job.ts --list <absolute path of the machine's list>
```

It does the same as `mac/keeper.ts`, with two settings in the job's environment:

| Setting | What it is |
|---|---|
| `WIDEAWAKE_UID` | The number of the account it works in, as `id -u` prints it. **It must be there.** In any other account the program ends at once, with 0, and does nothing |
| `WIDEAWAKE_LOG` | The full path of the file its lines go to, in a folder that is there. When the file has grown over 262,144 bytes it is moved to the same name with `.1`, in the place of the one before. Without this setting the lines go to the output. The file must lie in that account's own home: a job without `WIDEAWAKE_UID` runs in every account, and the first one there would own the file |

Let the job start it again only after an end that is not 0. A signal such as `kill` ends it with another number, so that it comes back. **To stop it, unload the job.**

In this log a build that failed is told by the name of its error, by the number of a refusal, or by the place and the rule a list broke. It is never told by the error's own words: a path or a person's name could be among them. `wideawake build` shows you the whole. This holds for this file alone: Node prints an error that nobody caught, with its words, on the error output, so let the job send that to `/dev/null`.

## Keeping the Mac awake

While a reply is being written the program asks the Mac not to go to sleep, with the system's own `caffeinate`. It goes on asking for up to a minute where the site does not take the finished reply, and stops 10 seconds after nothing is left to do. A reply the site has not taken by then is still sent, when the Mac is awake and the site answers.

It does not wake a Mac that sleeps, and it does not keep one awake to wait for messages: a message waits at the site until the Mac is awake. Whether your Mac sleeps at other times is your setting.

## What the log says

The program writes its log to its output, or to the file of `WIDEAWAKE_LOG`: the time, the project's id, and a fixed line. A line never holds a message, a reply, a key or the words of a mistake in your own code. The lines that ask something of you:

| Line | What it means, and what to do |
|---|---|
| `live is off:` and a word | The file `live` says something the program does not know. `line`: a line of no known form. `not on`: there is no `on`. `twice`: a line of one kind is there twice. `name`: a name of a model or an effort that cannot be one. `number`: `cold-starts` is not 0 to 20. `unreadable`: it is no plain file, or too long |
| `no chat:` and why | The site or `certificates` is missing. Supply it and start the program again |
| `the chat cannot be begun: the adapter cannot be loaded` | Your adapter has a mistake. The build's own line in the log may say more. Put it right and start the program again |
| `the chat cannot be begun: record cannot be held` | Another program has the project's `live-record` open: the program runs twice. Stop one. Or `live-record` is a link or no plain file, may not be opened, or has a second name (a hard link). Put the plain file back, or move away what is there |
| `the chat cannot be begun: record cannot be read` | `live-record` is damaged, or larger than 64 MB. See [the record](#what-is-counted) |
| `the chat cannot be begun: record cannot be written` | A new `live-record` could not be begun. Look whether the disk is full |
| `the chat cannot be begun`, alone | A fault with no words of its own. The likeliest: your adapter's `timeZone` is not a zone's name, such as `Europe/Berlin`. Put it right and start the program again |
| `no lead:` and why | No message is answered. `conversation` is not there, cannot be used, or names a folder that is not the project's own; or `keep-out` is there and cannot be read. Put the file right; it needs no restart |
| ``what waits is not told: `display.json` cannot be read`` | Replies go on, but a copy is not told the item or what waits on you. Build the list again |
| `the chat failed`, alone or with a cause | The project's chat was closed and is begun again after 5 minutes |
| `the keychain holds no token for the site`, `the keychain gave no answer` | The Mac's key is missing or has the wrong form, or the keychain is locked |
| `the site did not take the token` | The key is no longer good, or the site's routes for the Mac are off |
| ``no key, or `main` cannot be read: nothing is read`` | Your adapter gave no key, or could not read `main`. Messages wait |
| `the clock of this computer is behind: nothing is read` | Set the clock. Messages wait |
| a number and `refused, old` or `refused, check` | So many messages were not answered: they were too old, or did not pass the check of their signature |
| `the check of the program` and how it ended | The model's program did not pass its trial, or could not be tried. No copy is started. After a change of that program it is tried again |
| `the program tells the model of more tools than a copy has, so a fresh start costs more` | The model's program passed its trial, and the chat goes on. This version sends the model a longer list of tools than it needs to, so a fresh start can cost about twice as much. The copy can use none of them. Said once for each version |
| `a copy was not started:` and why | The program could not tell for certain which files in the conversation's folder a copy may not read: git gave no whole answer there, there are too many files it does not have on record, or it is one of the two in [the limits](#the-limits-you-meet). Messages wait, and none of the day's limits is used up. It looks again every minute, less often where a look is slow, and after 5 minutes at the latest. It says another word when there is one |
| `the program cannot be started: it is not there` | The model's program is not at `~/.local/bin/claude`, or at the path in `WIDEAWAKE_PROGRAM`. Messages wait. Install it; that needs no restart |
| `the program cannot be started: its path holds "="` | The model's program lies in a folder with `=` in its name. Name another path in `WIDEAWAKE_PROGRAM` and start the program again |
| `the wall broke: this program must be started anew` | See below |
| `the Mac cannot be kept awake for the chat` | `caffeinate` ended early or could not be started. Said once. Replies are written all the same, unless the Mac goes to sleep |
| `ends:` and a word | Only from the job's entry. A signal's name: something ended it, and the job starts it again. An error's name, perhaps with a code: a fault nobody caught, or a file of the program that is missing. If it comes back after each start, put the program in place again |
| `ends: its Node is gone` | The program says this of itself too, with either entry: an upgrade took away the Node it runs on. Start it with the new one |
| `the chat's part cannot be loaded` | The clone is not whole. Lists are built, and there is no chat |

A fault that comes back with the same words is said once, not every 5 minutes. It is said again when the words change, or after a start that worked.

## When to start the program again

Stop it, and start it with the same command.

**After `the wall broke`.** A copy was seen with a tool it may not have, or using one. The program ends the copies of every project at once and starts no more, whatever you write in `live`. Your message is not lost: it stays at the site and waits, no reply comes, and one that was being written stops. The lists are built as before. Once the program is started again it tries the model's program anew before the first copy, and then answers what waits, if it is less than a week old. If the line comes again, switch the chat off.

**After you change an adapter.** The chat loads an adapter once. The builds of your list take each change at once; the chat does not.

## What is counted

The data folder gets a file `live-usage.json`, one entry a day, the last 60 days. It holds numbers only:

```json
{ "format": 1, "days": { "2027-01-31": { "messages": 3, "written": 1200, "read": 90000, "fresh": 400, "out": 700 } } }
```

`messages` counts the model's messages, **not the replies you got**. One reply can take several: each time the copy looks something up and goes on, that is one more. The other four are tokens: written to the model's cache, read from it, read fresh, and written by the model.

The program also keeps `live-record` there, what it has done, so that it goes on where it stopped. It holds ids, days and check sums, no text. **Do not edit it.** If it is damaged, or has grown above 64 MB, the chat does not begin. You can then move the file away, and a new one is begun. Three things follow: messages written before that moment are refused as old, today's count of replies and of new chats begins again, and a new copy is not told the replies from before.

## What is taken out of a reply

The program on the Mac sends a reply through a screen before it leaves. What the screen finds is replaced by words that say what it was:

- `[address left out]` for an email address;
- `[number left out]` for what could be a telephone number;
- `[key left out]` for what has the shape of a key or token, and for the Mac's own key for the site.

The site checks a second time, for addresses and numbers only: it refuses a message or a reply that holds one, and it stops a reply's live words.

The screen lets through much that only looks like a number: dates, a clock time beside a date, the date and time in a file's name such as `backup-20261223-101532.tar.gz`, times in milliseconds, lines of a file such as `notes.ts:1200-1400`, versions such as `tool@5.0.0` and `package@^4.x`, a package's address with a version in it, paths made of words with folders such as `v2`. **Some harmless things are damaged on purpose,** because nothing tells them from a number: `lines 1020-1043`, `12345678 bytes`, `1920x1080 2560x1440`, the number of a run or a question in a web address. Read the reply in the lead's own session where the exact figures matter.

**It is not a promise.** It knows shapes. A number, an address or a key written another way gets through, as `ana (at) example.test` does, or a number with commas between its groups. What must never reach the site should not be in the lead's conversation.

The rest of the dashboard, the display and the notes on items, keeps its own screen, which is not this one.

## The site's settings

The site's live chat is off when `LIVE` is missing, or is anything but `on`. While it is off, its addresses answer "not found".

| Setting | What it does |
|---|---|
| `LIVE` | `on` switches the live chat on |
| `CHAT` | Must be `on` too. It is the dashboard's setting for chat |
| `ANSWERS` | Must be `on` too, with a key: your messages and cards are signed, and checked against that key. It also needs what answering always needs, such as `SITE_HOST`, and it is off while `REGISTRATION` is `on` |
| `PROJECTS` | The site's list of projects. The program on the Mac asks for a project by its id, which only a site with this list answers, even where you have one project |
| `MAC_ROUTES` | `on` lets the Mac in, the courier and this program alike |
| `ACCESS_AUD_MAC` | Which application of the sign-in gate the Mac comes through. Without it the Mac's routes are off |

`PROJECTS` is one line of JSON. Each project in it has its `id`, its `readers` with `owner` among them, `macKeyId`, the id of the Mac's key for that project, and `answerKey`, the key of its answers. `PROJECT`, `MAC_KEY_ID` and `ANSWER_KEY` are the same things for a site with a single project; a site that has them beside `PROJECTS` is off.

`LIVE` also counts as off while a reader is labelled `stand-in`. That is the name the site stores replies under, so no person may carry it.

## The room, for the live lines

The open lines of a project are held by a "room": one live object at the host for each project. A project's own deploy file sets it, with `main` naming `site/src/worker.ts`. The package does not hold that file yet, so today this works only from a clone of the repository:

```toml
[[durable_objects.bindings]]
name = "ROOM"
class_name = "Room"

[exports.Room]
type = "durable-object"
storage = "sqlite"
```

**The choice of `exports` cannot be taken back.** It cannot be mixed with `migrations`, the older way of saying the same.

**After the first deploy with these lines, the host refuses to roll back past it.** This holds whether `LIVE` is on or not. An older site then needs a deploy of its own. Its file has no binding and says:

```toml
[exports.Room]
type = "durable-object"
state = "deleted"
```

That deploy deletes the room's storage.

A live deploy file does not get these lines until the chat goes live. Without them the site runs as before: stored replies work and live words do not. With `LIVE` on, the three routes for lines answer `no-room`; with it off, they are not there.

## The tables

The live chat keeps two tables, made by the file `site/schema-live.sql`, beside the tables answering already uses.

1. **First** put the version of the site that knows these tables online.
2. **Then** run the file on its database. A site that does not know the tables would take the database for one it cannot trust.

Without the tables, the live chat answers `not-ready` and the rest of the dashboard works.

**Once the tables are there, do not put back a version of the site that does not know them,** unless you have first exported the two tables and removed them. It would not trust the database, and the page would not unlock.

**The file must run to its end.** If it stops part way, the site no longer trusts its database: the page does not unlock, and every answer, approval and message is refused. Run the file again. That is safe.

**Never run `ANALYZE` or `PRAGMA optimize` on the site's database.** `ANALYZE` adds a table, which the check of the tables refuses, with the same result. `PRAGMA optimize` can add the same table.

## What is kept

Chats are kept for good. Nothing in the site deletes a message or a card.

## What your project's adapter must supply

An adapter is the part that reads your project's records for the dashboard. Before a message can be answered, the program on the Mac has to know that it is really yours. It checks the certificate that signed the message, and for that your project's adapter hands over what your `main` says, through a function named `certificates`. Your adapter's `index.ts` exports it.

**It is an ordinary function, not `async`.** It reads everything it needs before it returns.

**It takes** one object with three values:

- `repo`: the full path of your repository's folder on the Mac. It must be a whole clone, not a shallow one: `git rev-parse --is-shallow-repository`, run in that folder, prints `false`. If it prints `true`, `git fetch --unshallow` there makes it whole.
- `hostname`: the bare name of your dashboard, such as `dashboard.example.com`, without `https://`.
- `project`: your project's id, exactly as the site has it in its settings.

**It gives** an object with two things:

- `where`: an object with exactly these four. `project` and `hostname` are handed back as they came. `keys` is the list of your public keys, read from `main`. `timeZone` is the zone of your project's day, by its name, such as `UTC`. A name with a digit in it, such as `Etc/GMT+5`, is not taken.
- `another`: a function. It is given the certificate and answers one question: does `main` hold a different certificate under the same id? It answers exactly `true` or `false`, at once. Anything else counts as "there is another". How your records write a certificate down is up to your project.

Only `keys` and `another` come from `main`. Read both from `main` as it stands at that moment.

The shape, with made-up names (`readMain` stands for your own reading):

```ts
export function certificates({ repo, hostname, project }) {
  const main = readMain(repo); // throws when `main` cannot be read
  if (main.keys.length === 0) return null;
  return {
    where: { project, hostname, keys: main.keys, timeZone: 'UTC' },
    another: (certificate) => main.holdsAnother(certificate),
  };
}
```

**A key** in the list looks like this:

```json
{ "spki": "...", "from": "2027-01-31", "until": null }
```

- `spki`: the public key itself. It is a P-256 key in its standard encoding (SPKI), written as base64url without `=`.
- `from`: the first day the key counts, as year, month and day.
- `until`: the day from which it no longer counts. It comes after `from`. Write `null` for no end; do not leave it out.

On any day at most one key may be in use. The key that counts for a certificate is the one in use on the day the certificate begins, in your `timeZone`. If no key is in use that day, the certificate does not count. **One entry of a wrong form makes the whole list count for nothing**, and so do two keys in use on one day.

**It gives null** when your project holds no key. Then no message counts.

**It throws** when `main` cannot be read, and when the clone is shallow. That is not a "no". It means "ask again later".

**When something in `where` is wrong,** such as a name, the time zone or a key, messages are refused, and no reason is given.

**When `another` is wrong, the chat may seem to work.** One that always answers `false` leaves out a check, and nothing shows it. Test both answers: `false` for a certificate that `main` holds as it is or not at all, `true` for one that `main` holds with other content under the same id.

**An adapter without `certificates` has no chat.**

**It runs inside the program, and nothing else runs meanwhile.** A `git` call of yours that hangs stops the builds and the chats of every project until it ends. Give each call a time limit.
