# Live chat

An optional part of the dashboard, only partly built. It is on `main`, and in no release yet.

**Today nothing answers a message.** The site can store and check messages. The program on the Mac that would answer them is not built, and neither is the chat on the page. There is nothing to switch on yet. This page says what to set later.

The notes you can write on an item today are a different thing, and work as before.

## What is built

The site can:

- take a message you signed, check the signature, and store it;
- hand the waiting messages to a program on the Mac, and store its reply;
- keep a reply's card: words it offers to pass on, which only you can send, or a question of yours to answer;
- give a chat back to you, the owner, and to no other reader;
- open a live line for your phone and one for your Mac, through which a reply's words can pass while they are written. Nothing uses the lines yet.

## The settings, for later

The live chat is off when `LIVE` is missing, or is anything but `on`. While it is off, its addresses answer "not found".

| Setting | What it does |
|---|---|
| `LIVE` | `on` switches the live chat on |
| `CHAT` | Must be `on` too. It is the dashboard's setting for chat |
| `ANSWERS` | Must be `on` too, with its key, `ANSWER_KEY`: your messages and cards are signed, and checked against that key. It also needs what answering always needs, such as `SITE_HOST`, and it is off while `REGISTRATION` is `on` |

`LIVE` also counts as off while a reader is labelled `stand-in`. That is the name the site stores replies under, so no person may carry it.

The program on the Mac will come in through the Mac's routes, which have settings of their own, as for the courier today.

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

**An adapter without `certificates` has no chat.** The program on the Mac that will ask for it is not built yet.
