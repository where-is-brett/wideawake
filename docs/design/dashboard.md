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
| Display format | The one shape the site shows: groups, items with their fields, decided items, usage. Versions 1 and 2; format 2 takes the optional `heavy`, `reworked` and `plan` | `format/display.ts` |
| Contract | Data rules shared by the page, the site and the Mac side, as one plain JavaScript file with no imports, so one text runs under WebCrypto and Node | `format/contract.js` |
| Build | Reads a project's `main` read-only and writes its display | `mac/build.ts`, through an adapter chosen in `mac/registry.ts` |
| Courier | Carries the display out and answers and chat in, one child per project | `mac/courier/courier` |
| Wake | Tells a project's lead that something waits, with one fixed sentence and nothing of the answer or chat in it | `mac/courier/wake` |
| Site | Routes, the per-project store, the page | `site/src/`, `site/public/` |

**The plan block.** A project's adapter may add `plan` to a format 2 display: what is under way now, with how much of it is done out of its total; what comes next, in order; and a few lines for later. The page draws it as a Plan entry on Home and a screen at `#/plan`, from the block alone; the dashboard keeps no plan of its own. The site sends the block only while its `PLAN` setting is `on`; otherwise the state leaves it out and a push that carries one is still stored. Deploy order: the site goes out with this format before any adapter sends a plan, by `PUT /mac/display` or `node mac/wideawake.ts push`, since an older site refuses the block on a write and fails every state read on a stored display that has one. The courier checks a display's top keys exactly: the eight of format 1, and `plan` with them on format 2, walked and screened like the rest. Open limit: a display with `heavy` or `reworked` still does not pass the courier.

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
- **On the machine**, the courier checks every answer's shape (`mac/courier/courier`). A project's answers command then runs the full checks against the repository before it prints a line for the lead to land. That command is project-specific today: it lives in that project's adapter. The general form, a `signed_answers` extra of the core reading keys from an administrator-owned file, is designed and not built.
- **Approvals of heavy actions** carry their own proof, checked on the machine against a DER signature (the heavy approval checker under `mac/`, and `heavy/proof.mjs`, with its tests). The proof covers the action's lines; the card's heading and option labels are not in it.
- **Receipts are not signed.** The page learns what became of an answer from receipts the Mac posts. Anything holding the Mac's token can post one that is not true, so the page can show an answer as landed when it was not, or let an item be answered again. A receipt never makes an answer count; the record on `main` is what counts. See [the threat model](threat-model.md).

The contract has its own test files under `format/` (`contract-passkey.test.ts`, `contract-signatures.test.ts` and others). The path from a tap to the Mac is covered by `site/test/answering-end-to-end.test.ts` ("on: a tap answered on the card reaches the Mac").

## Holds

The page waits for news with a held request of at most 45 seconds (`HOLD_MAX_S` in `site/src/routes.ts`). The time is not charged on the current host, so the page is quiet without polling.

## Designed, not built

- **The site's own sign-in**: passkey sessions and a machine key the courier signs with, so the host's gate becomes an optional outer layer. Enrolment compares a short code at the admin login against the phone.
- **A second host** behind a small host interface. Its design records where that host is weaker.
- **The records adapter on the Mac side**, replacing the per-project adapters. The adapter is built (`adapters/records/`); today only the local preview uses it.
- **Display push through the site only.** `mac/push.ts` can still write the store with the host's tool.

## Checked against

`format/display.ts`, `format/contract.js`; `site/src/access.ts`, `routes.ts`, `bound.ts`, `lock.ts`, `answer-routes.ts`, `answers-store.ts`, `settings.ts`; `mac/build.ts`, `mac/registry.ts`, `mac/push.ts`, the heavy approval checker, `mac/courier/courier`, `mac/courier/wake`; `heavy/proof.mjs`. Tests: `site/test/projects-walls.test.ts`, `projects-route-table.test.ts`, `projects-bound.test.ts`, `answering-end-to-end.test.ts`, `lock-gate.test.ts`; `format/contract-*.test.ts`; `mac/courier/wake.test.ts`.
