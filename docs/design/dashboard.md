# The dashboard and signed answers

## What it is for

The principal is not at the desk all day. The dashboard is a private page for each project, built for a phone, with one front page that lists them. A project's page shows what waits on them there: each open question with its proposal, what the work is doing, and token use. It lets them answer there. It is optional; the method works without it.

One site serves 1 to 8 projects, each with its own readers, Mac key id and answer key. With such a list of projects, `/` lists them and each has its page at `/p/<id>/`; a site set up for a single project serves its page at `/`. There is no one waiting list across projects.

The hard requirement: **nothing on the page, and nothing at the site, can make an answer count as the principal's.** An answer counts only after its signature is checked on the machine, against the record on `main` it answers.

## The parts

```mermaid
flowchart LR
  R["Project repository<br/>records on main"] -->|read-only| B["Mac: build<br/>(an adapter per project)"]
  B --> DSP["Display<br/>format 1 or 2"]
  DSP -->|courier: PUT display| S["Site<br/>Worker + SQL store"]
  S --> P["Phone page"]
  P -->|signed answer| S
  S -->|courier picks up| M["Mac: check the answer<br/>against main"]
  M -->|wake: one fixed sentence| L["The project's lead session"]
```

| Part | What it does | Code |
|---|---|---|
| Display format | The one shape the site shows: groups, items with their fields, decided items, usage. Versions 1 and 2; format 2 takes the optional `heavy`, `reworked` and `plan`, a group's `place`, and on a decided item `by`, `question` and `why` | `format/display.ts` |
| Contract | Data rules shared by the page, the site and the Mac side, as one plain JavaScript file with no imports, so one text runs under WebCrypto and Node | `format/contract.js` |
| Build | Reads a project's `main` read-only and writes its display | `mac/build.ts`, through an adapter chosen in `mac/registry.ts` |
| Keeper | Rebuilds a project's display when its `main` moves and every hour, and does not send it; `wideawake keeper` in a dashboard's folder | `mac/keep.ts`, `mac/keeper.ts`, `mac/rebuild.ts`, `mac/main-commit.ts`, `mac/list-file.ts` |
| Courier | Carries the display out and answers and chat in, one child per project | `mac/courier/courier` |
| Wake | Tells a project's lead that something waits, with one fixed sentence and nothing of the answer or chat in it | `mac/courier/wake` |
| Site | Routes, the per-project store, the page | `site/src/`, `site/public/` |
| Live chat | What the site stores and checks: signed messages, replies and cards. Off until `LIVE` is `on` | `site/src/live-routes.ts`, `site/src/live-store.ts`, `format/live-message.js` |

**The plan block.** A project's adapter may add `plan` to a format 2 display: what is under way now, with how much of it is done out of its total; what comes next, in order; and a few lines for later. The page draws it as a Plan entry on Home and a screen at `#/plan`, from the block alone; the dashboard keeps no plan of its own. The site sends the block only while its `PLAN` setting is `on`; otherwise the state leaves it out and a push that carries one is still stored. Deploy order: the site goes out with this format before any adapter sends a plan, by `PUT /mac/display` or `node mac/wideawake.ts push`, since an older site refuses the block on a write and fails every state read on a stored display that has one. The courier checks a display's top keys exactly: the eight of format 1, and `plan` with them on format 2, walked and screened like the rest. Open limit: a display with `heavy` or `reworked` still does not pass the courier.

**What the new look adds to the format,** all optional and on format 2 only; without them a display gives what it gave before.

| Key | What it says | Rule |
|---|---|---|
| `plan.now.short` | The goal's name in a few words | At most 28 characters |
| `plan.now.pieces` | The goal's parts: `id`, `title`, `group`, `state` (`done`, `building`, `todo`), `day`, `waits` | 1 to 40, as many as `total`, as many done as `done`; `day` is null until done |
| `plan.past` | Goals reached: `id`, `title`, `day` | At most 20, written newest first; the format does not check the order |
| `plan.asks` | Decisions about the plan as a whole | At most 10 ids |
| `groups[].place` | The group's fixed place, 0 to 39, so that a drawn map stays the same when a group comes or goes | On every group or on none, each once |
| `decided[].by`, `question`, `why` | Who decided (`principal` or `coordinator`), what was asked, and the reason | |

An id in `waits` or `asks` that is no waiting item, and a piece's `group` that is no group, refuse nothing: the page will leave them out. `PLAN` off withholds the plan block with all that is new in it. `place`, `by`, `question` and `why` are not of the plan and go out whatever `PLAN` and `LOOK` say, to the readers who see the area and the decision already.

Deploy order: the site first, then the courier on the Mac, which must know the new id places, then an adapter. An older site refuses a display with any of these keys, also one without a plan, and fails every state read once such a display is stored. So going back to an older site needs a display without them pushed first.

**The look.** While the site's `LOOK` setting is exactly `on`, the two start pages served are a new look's (`site/public/app/look/`, `site/public/look/`), at the same addresses as today's; their own addresses under `/look/` are never served. Anything else, and no setting, is today's page: the same files, the same state, the same drawing. The setting and the chosen theme do not enter the state. The new look has its own stylesheet, `site/public/app/look/base.css`, so until today's is retired a change to `app.css` goes into `base.css` too.

The site runs as a serverless worker with a SQL store, on the current host. It is written runtime-neutral and tested under Node, with the store behind one interface and an in-memory store in tests.

## Who may call the site today

The site sits behind the host's sign-in gate. Every request carries a token the gate signed. The site checks the signature, issuer, expiry and audience itself (`identify` in `site/src/access.ts`):

- a **reader** must match a configured reader for the project;
- the **Mac** uses a separate audience and a service token, and must match the configured key id.

Routes under `/mac/` refuse anyone but the Mac, and reader routes refuse the Mac (`site/src/routes.ts`).

On top of that, the page is locked behind a passkey. Each API request carries a header signed by a session key that a passkey assertion certified. The site refuses a request whose time is more than five minutes off, and a session lasts at most twelve hours (`LOCK_HEADER`, `REQUEST_SKEW_MS`, `SESSION_MAX_MS` in `format/contract.js`; `lockGate` in `site/src/lock.ts`).

## Walls between projects

One site serves several projects. Every route names its project in its path (`/api/p/<id>/...`, `/mac/p/<id>/...`). A handler gets a store bound to the one project the caller was authorised for. Every method of that store refuses any other project before it reads that project's rows; methods keyed by an id first check, within the bound project, that the id belongs to it (`storeFor` in `site/src/bound.ts`).

Tests (`site/test/projects-walls.test.ts`): "every refusal looks alike", so a refusal does not reveal that another project exists; "ids of alpha are misses under beta"; "the bound store of beta refuses the ids of alpha before it reads them"; "an answer signed for alpha is refused under beta". `projects-route-table.test.ts` fails if a route exists that the table does not list, so a new route cannot skip the wall test.

The claim stops at the site. On the machine, every project's sessions and the courier run as one user. See [threat-model.md](threat-model.md).

## Signed answers

```mermaid
sequenceDiagram
  participant P as Phone (passkey)
  participant S as Site
  participant M as Mac
  participant L as Lead
  P->>P: passkey certifies a session key
  P->>S: answer + session signature over its hash
  S->>S: verify the chain under the one trusted key; store
  M->>S: courier picks up answers
  M->>M: check signature, and the item's fields against main at the commit it was built from
  M->>L: wake: "the dashboard has something waiting"
  L->>L: land the answer as the principal's words
```

What the signature covers (`answerHash`, `answerMessage` in `format/contract.js`):

- the answer's id;
- the project;
- the item;
- the kind of answer;
- the choice;
- the text shown;
- the day;
- a hash of the item as shown (`rev`);
- the commit the display was built from (`builtFrom`).

A tap therefore signs what the principal saw, apart from a heavy card's heading and option labels (below). If the display was false, the signed fields differ from the record on `main` at that commit, and the machine refuses the answer.

- **At the site**, the answer is refused unless its chain verifies under the one trusted key (`postAnswer` in `site/src/answer-routes.ts`). This stops a stranger from storing answers. It does not make one count.
- **On the machine**, the courier checks every answer's shape (`mac/courier/courier`). A project's answers command then runs the full checks against the repository before it prints a line for the lead to land. The command is the adapter's: its own file, or the general one around the adapter's `answers` part, which reads keys from an administrator-owned file ([answering from your phone](../guide/answering.md)). It runs as the sessions' user. The check inside the core, a `signed_answers` extra, is designed and not built.
- **Approvals of heavy actions** carry their own proof, checked on the machine against a DER signature (the heavy approval checker under `mac/`, and `heavy/proof.mjs`, with its tests). The proof covers the action's lines; the card's heading and option labels are not in it.
- **Receipts are not signed.** The page learns what became of an answer from receipts the Mac posts. Anything holding the Mac's token can post one that is not true, so the page can show an answer as landed when it was not, or let an item be answered again. A receipt never makes an answer count; the record on `main` is what counts. See [the threat model](threat-model.md).

The contract has its own test files under `format/` (`contract-passkey.test.ts`, `contract-signatures.test.ts` and others). The path from a tap to the Mac is covered by `site/test/answering-end-to-end.test.ts` ("on: a tap answered on the card reaches the Mac").

## Live chat: built, off

Built so far are the site's routes, its store, the room and the program on the Mac that answers. The page has no chat, nothing writes the file that names the lead's conversation, and there is no installing, so none of it is ready to use. The site's part is off unless `LIVE` is `on`, the Mac's unless a project's `live` file says `on`; [the guide](../guide/live-chat.md) has both.

On the Mac it is part of the keeper started with the machine's list (`mac/keeper.ts`, `mac/live/`); `wideawake keeper` has none of it. Each project has its own parts: a reader of the site's waiting messages and a line to its room, a desk that decides what is answered next, a record of what it has done, and copies of the lead's conversation, at most three at once over all projects. A copy is started with tools that read and none that write, and what it says is screened before it leaves the Mac. A fault of one project's parts closes and begins that project's chat again; it stops no other chat and no build. One thing does hold for all: where a copy is seen outside its bounds, the copies of every project are ended, and none starts until the program starts anew. The chat's part is loaded when the program runs, so that a fault in loading it stops no build. The installed command uses `mac/keep.ts` alone, and its package carries nothing of the chat.

| Who | Routes | What they do |
|---|---|---|
| The page | `POST /api/live/chats/<chat>`, `POST /api/live/chats/<chat>/again`, `POST /api/live/cards/<id>` | Store a signed message, a signed "ask again", a signed card |
| The page | `GET /api/live/chats/<chat>` | Read a chat |
| The page | `POST /api/live/ticket`, `GET /api/live` | Open the phone's line with a ticket good for one use |
| The Mac | `GET /mac/live/waiting`, `POST /mac/live/read`, `replies`, `stopped`, `cards` | Take what waits, and store what became of it |
| The Mac | `GET /mac/live` | Open the Mac's line |

Each project has a **room**, which holds its open lines and passes a reply's words from the Mac to the phone while they are written (`site/src/room.ts`, `room-rules.ts`). It keeps none of the words.

After a write is stored, the route tells the room: the Mac that something waits, and the phone which chat to read again. A repeat tells again, since the first answer may have been lost. When a session is stopped, or the check is switched, the room closes the phones' lines. A room that fails or does not answer changes no answer the caller gets, and nothing stored is lost; each call to it is given up after 3 seconds. A closing of the phones' lines that fails is tried again within that time (`room-port.ts`). A line the room gets to too late is not opened.

## Holds

The page waits for news with a held request of at most 45 seconds (`HOLD_MAX_S` in `site/src/routes.ts`). The time is not charged on the current host, so the page is quiet without polling.

## Designed, not built

- **The site's own sign-in**: passkey sessions and a machine key the courier signs with, so the host's gate becomes an optional outer layer. Enrolment compares a short code at the admin login against the phone.
- **A second host** behind a small host interface. Its design records where that host is weaker.
- **The end of the per-project adapters.** The records adapter (`adapters/records/`) is in the package, as `wideawake/records`. Its part for answers is built, but nobody has walked it on a real Mac and it is not offered yet, and no project has changed over to it.
- **Display push through the site only.** `mac/push.ts` can still write the store with the host's tool.

## Checked against

`format/display.ts`, `format/contract.js`; `site/src/access.ts`, `routes.ts`, `bound.ts`, `lock.ts`, `answer-routes.ts`, `answers-store.ts`, `settings.ts`, `live-routes.ts`, `live-store.ts`, `room.ts`, `room-rules.ts`, `room-port.ts`; `mac/keeper.ts`, `mac/live/chats.ts`, `setting.ts`, `used.ts`; `mac/build.ts`, `mac/registry.ts`, `mac/push.ts`, the heavy approval checker, `mac/courier/courier`, `mac/courier/wake`; `heavy/proof.mjs`. Tests: `site/test/projects-walls.test.ts`, `projects-route-table.test.ts`, `projects-bound.test.ts`, `answering-end-to-end.test.ts`, `lock-gate.test.ts`, `live-flow.test.ts`, `live-line.test.ts`, `room.test.ts`; `format/contract-*.test.ts`; `mac/courier/wake.test.ts`.
