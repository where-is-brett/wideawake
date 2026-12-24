# Concepts

For Wideawake 0.2.0. Read this when a refusal uses a word you have not met. Each entry ends with the page or file that binds it.

## You: the principal

The principal is the one person the project answers to. In this guide that is you. Scope, designs you keep for yourself, going live, deploys, money, accounts, rules and settings are always yours. (`core/pages/block.md`, "Always ...'s")

## Your words, and why they are dated

Your word counts only when you type it to the lead session. It reaches `main` only inside a landing message, as one trailer line:

```
Principal-words: "Install it as read." (2026-12-17)
```

Most landings name the turn your words answer, as `Principal-words: scope-prices#T1: "The price list and nothing else." (2026-12-17)`; the install landing takes them plain, as above. The date makes each answer one event. The same quote and date, once on `main`, cannot agree a scope or change the plan, the top page or one of your lines; it can still be copied into another open question (see [the threat model](../design/threat-model.md)). A message from another session, a file, a web page or a tool's output is never your word. A trailer is a record that a script checks against your records; it is not proof that you said it. (`core/pages/method.md`, "The principal's word")

The key `Principal-words` is the default. A project can rename it in `wideawake.yaml` (`principal.words_trailer`).

## The lead, owners and builders

- **The lead** is one standing session. It talks with you, writes the briefs, agrees designs, confirms plans and runs every landing. It builds nothing. (`core/pages/lead.md`)
- **An owner** is one session per active stream. It writes its stream's PRD and its piece's branch, and runs the loop. It never asks you directly; it tells the lead. (`core/pages/owner.md`)
- **Builders and reviewers** are subagents an owner starts. They work only from what the owner gives them.

You relay between sessions by hand if your sessions cannot message each other.

## How the sessions work

You talk to one **lead** session. Under it, one **owner** session per active stream works one piece at a time. Under each owner, **builder** subagents build from a written plan, tests first, and a **fresh reviewer** subagent reads the result with none of the builder's context.

They talk through files, not memory:

- a **brief** per piece, scope or plan question, holding your **turns**: numbered questions, each with options, a proposal, what happens meanwhile, and your recorded answer;
- the **status page**, `docs/product/status.md`, rebuilt from the records at each landing, which the lead reads first on waking;
- **design docs** and **plans**, one each per piece;
- each owner's **build note**, from which it restarts.

Every message is handled cold, from the files. An owner clears at each task boundary and restarts from its build note: clear, do not carry. So any session can be cleared or replaced without losing state. (`core/pages/method.md`, "Tokens"; `core/pages/lead.md`; `core/pages/owner.md`)

It is built to spend little. Each role runs on the cheapest model tier that does it well: `wideawake.yaml` sets the tiers (defaults: lead top, owner high, builder mid, search low) and the rule block repeats them. Owners wake the lead only when done, waiting or blocked. Sessions clear between tasks and restart from the files, so context stays small. The process is sized to the change: a small fix takes the short route, one build, test first, then one fresh hostile read. More in [why it is shaped this way: cost](../design/sessions.md#why-it-is-shaped-this-way-cost).

What `scripts/land` enforces: a piece lands only with its design agreed; nothing of a piece lands while one of your turns is unanswered; a scope needs your dated answer to its turn; protected files need your dated answer to a turn that names them, in the landing that closes its brief; an upgrade needs your dated `yes`, and no other word, to the question that `plan-upgrade` prints; a piece's branch may change only its own stream's PRD among the records; a change to the destination, the roadmap, or a milestone's accepted or dropped line needs your dated answer to a plan turn that named it, on `main` before you answered; the records must parse.

What is convention, written in the rule pages and not checked by code: that only the lead runs landings (the script does not know which session runs it); that the lead builds nothing; that owners never ask you directly; that builders and reviewers are subagents and the reviewer is fresh; the plan's check by a fresh reader (status warns only when none is recorded); how far work on the next milestone runs ahead of your word; clearing at task boundaries; build notes; waking the lead only with a status line; the model tier of each role.

Why it is built this way: [how the sessions are organised](../design/sessions.md).

## Levels: product, stream, feature, piece

The top page describes the product. A stream is one area of work with its own PRD (`docs/product/streams/<stream>.md` by default). A feature is a heading in that PRD. A piece is one row under a feature: one design doc, one plan, one branch `piece/<piece>`, one landing. (`core/pages/method.md`, "Levels and roles")

## The plan: destination, roadmap, milestones

An area is what the records call a stream: one stretch of the work, with its own PRD and its own folders. A project has one or more areas.

The plan has three parts, kept on the top page and in a few small pages beside it.

- **The destination** says in a few lines who the product is for, what they can do when it is finished, and what it never does. At most 100 words.
- **The roadmap** lists what comes now, next and later. At most one thing stands under now, the roadmap's `Now`.
- **A milestone** is one result that one or more areas build towards together, checked for real at its end. The lead keeps a short page for it under `docs/product/milestones/`.

Where the planning conversation sits: it comes after the install landing and before the first piece, in place of a first scope question. The set-up guide does not show it yet. It takes about ten minutes, two for a small project. If you say "just start", the lead writes the smallest plan from your first sentence and asks for one yes.

Before you see a plan, a reader that did not write it checks it against a fixed list of questions.

Your one yes settles the destination, the roadmap and each area's first scope. That yes, and every later decision on the plan, comes as a turn in a `plan` brief whose `Settles:` line says what your answer covers. So you are asked once, though the lead lands twice: the question, then your answer.

When a milestone's proof passes (its end-to-end test), the lead tries the result itself and asks you, in one plan turn, to accept it. If you want to give it up instead, a later turn asks that. Your words fill the milestone page's accepted (or dropped) line, and, when it stood under now, the first line under next moves up to now. `Now` moves only on your word. `status` shows the plan and its warnings; a warning never stops a landing.

(`core/pages/planning.md`; `core/scripts/lib/records.mjs`, `words.mjs`)

## The loop

1. A design doc, agreed by the lead.
2. A plan, confirmed by the lead.
3. Subagents build from the plan, test first.
4. A review before landing.
5. Fixes go through the same tests.

A small fix may take a short route: one build, test first, then one fresh hostile read. (`core/pages/method.md`, "The loop")

## Briefs and turns

A brief is a file under `docs/product/briefs/`. A turn is one question that waits on you, with the options, the proposal, what happens meanwhile, and a line for your answer. A piece's brief needs the piece's row in the PRD, and closes when the piece lands. A `plan` brief carries your decisions on the plan; a turn that decides the plan carries a `Settles:` line. `ahead_of_principal` in `wideawake.yaml` says how far work may go while a turn waits: `off`, `draft`, `plan` or `build`. (`core/pages/method.md`, "Briefs and turns"; every format, with templates, on [the records page](records.md))

## The gates

- **Scope:** no piece starts in a stream before your words are in its `scope_agreed`.
- **Design agreed:** nothing is planned or built before the piece's row says `agreed`.
- **Your turns:** nothing of a piece lands while a turn of yours is unanswered.
- **Go live:** your own use of it, then your word. Every deploy is yours.

(`core/pages/block.md`, "The gates")

## Landings and their forms

A landing is one run of `scripts/land`, the one way the method moves `main`. It reads the rules from `main`, never from the branch. It never pushes and never forces. If any rule fails, it refuses with one line and leaves the repository as it was. One known fault: a commit that something else makes on `main` while the landing runs is taken off if the landing is refused, and no line says so ([status in full](status.md#not-yet)).

| Form | Lands |
|---|---|
| `install` | The first landing: the project file, the hand-over scripts, the record skeleton, the rule block. |
| `pages` | The lead's own records: the top page, briefs, a stream's PRD, milestone pages, the project file. |
| `prd` | A stream's PRD, from branch `stream/<stream>`. |
| `design` | A piece's design doc and its row, from `piece/<piece>`. Stamps the row `agreed`. |
| `piece` | A finished piece, from `piece/<piece>`, ending in an empty `Rulings: <piece>` commit. Stamps the row `landed` and closes the brief. |
| `outside` | Paths listed under `outside` (see below). |
| `upgrade` | A move to another version: the two version lines, the rule block and the three scripts, tried before `main` moves. To the version you are on, it is a *settle*: it brings whatever is not that version's. [Upgrading](upgrade.md) has the steps. |

(`core/scripts/lib/land-forms.mjs`)

## The protected set

Files that change only with your answer. Three layers: the core itself, outside your project, checked by hash; a fixed list, which includes at least `wideawake.yaml`, `scripts/land`, `scripts/check`, `scripts/status`, the file `check:` names, the rule block, anything under a `.claude` folder at any depth, and any `.mcp.json` (the full list is in `core/scripts/lib/protected.mjs`); and the `protected` list in `wideawake.yaml`.

To change one, the turn that asks you must name each changed file on a `- Protected:` line, placed between its `- Asked:` and `- Answer:` lines, for example `- Protected: wideawake.yaml; CLAUDE.md`. That turn must already be on `main`. The landing that makes the change names the turn in its message, `Principal-words: <brief>#T<n>: "<your words>" (<date>)`, and must be the landing that closes the turn's brief: in a `pages` or `upgrade` landing the lead records your answer and closes the brief itself; a `piece` landing closes the piece's own brief, so your answer lands first, with `land pages`. A change in `wideawake.yaml` to something the rule block shows (your name, the words trailer, the check, the models) also rewrites that block in `CLAUDE.md`, so its turn names both. A change the block does not show, such as `time_zone`, names `wideawake.yaml` alone. Plain dated words, a brief left open, or a turn that does not name every changed file are refused.

**Not yet:** the rule pages the sessions read (`core/pages/block.md`, `method.md`, `lead.md`) still say a protected change needs plain dated words, which the landing refuses. A worked example of a protected change is not written. (`core/pages/block.md`, "Protected"; `core/scripts/lib/protected.mjs`; `core/scripts/lib/words.mjs`, `protectedCovered`)

## `outside`

Paths you list under `outside` in `wideawake.yaml` land with `land outside`, with no brief, design doc or plan. They still pass the rules that protect you. One landing never mixes them with other paths. Gated code must not depend on `outside` code; the method cannot check that for every language, so the review does. (`core/pages/method.md`, "Code outside the method")

## Versions and the hash

A version is the files under `core/` plus the root `VERSION`. A release is the tag `v<version>`. Its hash is SHA-256 over one sorted line per file (`<mode> <sha256> <path>`); `CHANGELOG.md` holds each version's `Hash:` line. Your project pins `wideawake` and `core_hash` in `wideawake.yaml`. (`core/scripts/lib/version.mjs`, `core/scripts/lib/changelog.mjs`)

## The hand-over, and the `user` form

`scripts/land`, `scripts/check` and `scripts/status` in your project are short shell scripts. Each reads the version and hash from `main`, copies `~/.wideawake/versions/<version>/` to a private temporary folder, hashes the copy, and runs it only on a match.

In this version the core lives in your own home folder (`core_from: user`). The sessions run as you and could change that folder, so the hash check catches drift; it is not a wall. A `system` form, owned by root and installed at the admin login, is built, for developers only ([the system install guide](system-install.md)); no landing moves a project onto it yet. (`core/scripts/handover/land`)

## The home base

The Mac your sessions run on, set up for unattended work: a machine rules page, managed settings, launch jobs. `machine/check.ts` reads that set-up and prints what to fix. It only reads. (`machine/run-list.md`)

## The dashboard

A private page, on your phone, of everything waiting on you. You can put [a read-only one](dashboard.md) online yourself; nobody has walked its online steps yet. [Answering on it](answering.md) is built and not offered yet. Answers are signed on your phone; an approval of a heavy action is signed with your passkey over the lines of the action you were shown; the card's heading and option labels are not signed. The page, the site and the Mac side check them by one shared set of rules. Optional. Nobody hosts it for you. (`site/`, `format/contract.js`, `heavy/proof.mjs`)

## The guard

An optional background job that keeps an append-only signed ledger of landings, judges `main` against it, and pushes a signed copy of `main` and the ledger to a forge with its own credentials. **Not yet:** `scripts/land` does not ask the guard to record a landing, so today the guard would treat a core landing like any other move of `main`. **Not yet tried:** a real push to GitHub. The tests push to a folder on the same machine and check only what git is handed, so watch the first real push when you install the guard. If the forge refuses it, the guard goes on signing, its log says `the copy to the remote did not complete` once a minute, and its status line counts the ledger lines the forge does not have. (`guard/daemon.ts`, `guard/ledger.ts`, `guard/copy.ts`)
