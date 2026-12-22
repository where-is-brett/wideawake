# How the sessions are organised

The method runs a project as a small tree of agent sessions. Only one of them talks to the person. Sessions do not pass state to each other in conversation. Everything that matters is a file on `main` or on a piece's branch, so any session can be cleared or replaced at any time without loss.

This page says how the tree is shaped, what passes between its levels, and which parts the code enforces. Parts that are only practice are marked **convention, not enforced**.

## The tree

```mermaid
flowchart TB
  P(["Principal"])
  L["Lead session<br/>talks to the principal, builds nothing"]
  O1["Owner session<br/>stream A, one piece at a time"]
  O2["Owner session<br/>stream B"]
  B["Builder subagents<br/>build from the plan, test first"]
  R["Fresh reader subagents<br/>review, hostile read"]
  M[("main")]
  BR[("piece branch<br/>in its own worktree")]

  P <-->|"turns, answers"| L
  L -->|"brief: numbered turns"| O1
  L -->|"brief"| O2
  O1 -->|"design doc, plan,<br/>one status line"| L
  O1 -->|"the plan's task"| B
  O1 -->|"the diff and the design"| R
  B -->|"commits"| BR
  R -->|"findings"| O1
  O1 -->|"build note, Rulings commit"| BR
  BR -->|"land"| L
  L -->|"land: records, words, code"| M
  M -->|"status page, records"| L
  M -->|"records"| O1
```

### The lead

One standing session per project (`core/pages/lead.md`). The principal talks to it and to no other session. It:

- partners every brainstorm;
- writes the briefs that carry the principal's turns;
- agrees design docs and confirms plans;
- lands everything on `main`.

It builds nothing, and starts no subagent except for research on its own decisions. When the principal drops in, it gives them their list from the status page, one turn per message, most blocking first.

### Owners

One owner session per active stream, working one piece at a time (`core/pages/owner.md`). It writes only its stream's PRD and its piece's branch, `piece/<piece>`, in a worktree of its own. It runs the loop itself: design, plan, build, review, with the lead as the design's brainstorm partner. It never merges or pushes. It never asks the principal; it tells the lead in one line. If the principal types into an owner's session, the owner sends the lead the exact words at once. The lead checks them against that session before anything rests on them, and they reach `main` only in the lead's landing.

### The loop's subagents

Below an owner sit the subagents of the loop (`core/pages/method.md`, "The loop"):

- **Builders** take one task of the written plan and build it test first.
- **Reviewers and hostile readers** read the result against the design and the plan.

A builder or reviewer works from what the owner gives it and reads none of the rule pages (`core/pages/block.md`). Its report comes back inside the owner's turn, so the owner does not wake the lead for it.

**Why readers are fresh.** The method's pages ask for a fresh reader by name on the small-fix route; in practice every review uses one. A reader that shares the builder's context also shares its assumptions. It tends to confirm what the builder believed. A fresh reader gets the code, the design and the question, not the builder's reasoning. So it judges what is there, not what was meant.

Model tiers per role (lead, owner, builder, search) are set in the project file and printed into the generated rule-page block (`core/scripts/lib/pages.mjs`).

## What passes between them

| File | Written by | Read by | What it carries |
|---|---|---|---|
| Top page | Lead, on the principal's words | Everyone | What the project is, its streams, what is the principal's |
| Stream PRD | Its owner, or the lead for a stream with no owner | Lead, owner | Scope, what is in force, the features and the row of each piece with its state |
| Brief | Lead | Owner, lead | Where the work sits, what it is for, and the principal's turns: numbered `T1`, `T2`, ..., each with its question, who it needs, options, proposal, basis, what happens if the answer is otherwise, what happens meanwhile, when it was asked, and the answer |
| Status page | `scripts/status`, and rewritten by every landing | Lead on waking; the principal's list | The state of every piece, and every turn waiting, ordered by what it holds up |
| Design doc | Owner, agreed by the lead | Lead, builders, readers | What the piece is and why |
| Plan | Owner, confirmed by the lead | Builders | The tasks, test first, with their files |
| Build note | Owner | The owner's next session | Where the piece stands and where to start next |
| `Rulings: <piece>` commit | Owner, last on the branch | Lead, at landing | The rulings made during the build, and the minor findings deferred |
| Status line | Owner | Lead | One of `DONE`, `WAITING ON LEAD`, `WAITING ON <principal>`, `BLOCKED`, at the head of every report |
| Landing message | Lead | Everyone, on `main` | The principal's words, quoted and dated under the project's trailer |

## Clear, do not carry

Every message is handled cold, from the files (`method.md`, "Tokens"). An owner clears its context at each task boundary, after its build note is current. It then restarts from the note (`method.md`, "Tokens"). The lead clears only when nothing waits, the principal's last message is answered, and everything it heard is landed. Before clearing, it puts anything lasting the principal said into the page or brief where it belongs (`lead.md`).

This is what makes the tree robust. A session that drifts, runs out of context or is replaced loses nothing. Its successor reads the same files. There is no hidden state in a conversation for a successor to miss. It also keeps cost down, because no session carries a long history into the next task.

## Why it is shaped this way: cost

The structure exists as much to keep the work cheap as to keep it right. Every point below is **convention, not enforced**, except where the code is cited.

- **Each role on the cheapest tier that does it well.** The project file names a tier for each role, from `top` through `high` and `mid` to `low`. The defaults are lead `top`, owner `high`, builder `mid`, search `low` (`tiers` in `core/schema/wideawake.schema.json`), and they are printed into the rule-page block. Reviewers have no tier of their own in the schema; in practice they run a tier below the lead. Builders can run cheaper because they work from a written plan, not from judgement. Searching the code needs the least. The schema sets the defaults. Which model a session actually runs on is the harness's choice, not checked.
- **Quiet owners.** An owner messages the lead only when done, waiting or blocked, never to say nothing changed. A subagent's report returns inside the owner's turn and wakes no one (`method.md`, "Tokens").
- **Small context.** Sessions clear between tasks and restart from a short build note, so no session carries a long history into the next task.
- **Process sized to the change.** A small fix takes one build, test first, then one fresh hostile read, and the lead's check is its one full run (`method.md`, "The loop").
- **Readers where they pay.** A piece gets one fresh reader. More readers are added only where the piece touches money, personal data or sign-in. This is practice; the method's pages do not state it.
- **One full check per piece, and one at a time per machine.** Builders and readers run only the tests of the files they touch, and the full check runs once, at the piece's end; that is practice, beyond the pages' "the lead's full check is the one full run". Landings in one repository take a lock (`acquireLock`, `.git/land.lock`), but the one-at-a-time rule across a machine is practice.
- **Measure before adding machinery.** A rule or script is added when a recorded failure shows it is needed, not in advance. The lead keeps a one-line note each time the method slowed work or a script refused or passed wrongly (`method.md`, "Notes for Wideawake").

## What the code enforces, and what it does not

Every "Enforced" below holds for work that goes through `land`. A direct commit to `main` bypasses all of it; see [threat-model.md](threat-model.md).

| Part | Enforced? | Where |
|---|---|---|
| Only `land` puts work on `main`, and the rules are read from `main` | Enforced for work that goes through `land`. A direct commit to `main` is not stopped by the gate (see [threat-model.md](threat-model.md)) | `core/scripts/lib/gate.mjs`, `landing.mjs` |
| A branch changes only its own stream's PRD among the product records | Enforced for `prd`, `design` and `piece` landings; the code does not know who owns a branch | `ruleOneWriter` in `gate.mjs` |
| A worktree folder is never tracked | Enforced | `ruleWorktrees` in `gate.mjs` |
| Briefs, turns, PRDs and the top page follow their grammar: turns numbered in order, required fields, states, dates | Enforced: a broken record refuses the landing, and `status --check` fails on it | `readBrief`, `readStream`, `readTopPage` in `core/scripts/lib/records.mjs`; `ruleSound` in `gate.mjs`; tests `core/scripts/test/records.test.mjs`, `report.test.mjs` |
| The status page matches the records | Enforced: every landing rewrites it from the records, and `status --check` on `main` fails on a stale one | `statusEdits` in `landing.mjs`; `core/scripts/status.mjs`; `report.test.mjs` |
| A turn is not edited once it is asked | Enforced: once a brief is on `main`, its turns cannot change except their Answer, and a closed brief cannot change at all | `ruleTrail` in `gate.mjs` |
| A change that needs the principal's words lands only with a covering, dated trailer in the landing message, and a trailer on a branch's own commit counts for nothing | Enforced. Who wrote the landing message, and whether the words are genuine, is not checked: a trailer is a record, not proof | `core/scripts/lib/words.mjs`; `ruleWords` |
| A piece, or its design doc, does not land while a turn of its brief waits on the principal; a piece lands only when its row is `agreed` and its design doc is on `main` | Enforced. When a plan was written is not checked | `ruleAhead` in `gate.mjs` |
| The branch ends in a `Rulings:` commit | Enforced: its subject, and that its body holds no trailer | `ruleAhead`; `landPiece` in `land-forms.mjs` |
| Only the lead talks to the principal; owners never ask them | Convention, not enforced | `owner.md` |
| The lead builds nothing and starts no building subagent | Convention, not enforced | `lead.md` |
| One owner per stream, one piece at a time | Convention, not enforced | `method.md`, `owner.md` |
| Builders work test first; readers are fresh | Convention, not enforced | `method.md` |
| Build notes exist and say where to start next | Convention, not enforced | `owner.md` |
| Every report starts with a status line; an owner wakes the lead only with one | Convention, not enforced | `block.md`, `owner.md` |
| Sessions clear at task boundaries and restart from the files | Convention, not enforced | `method.md`, `owner.md`, `lead.md` |

The line between the two halves is deliberate. What the gate checks is what would let a session take a decision that is not its own. A session that ignores a convention costs time or tokens. Through `land`, it cannot land past an unanswered turn or an unagreed scope, change the protected set without the principal's dated words, or rewrite a turn on `main`.

## Checked against

`core/pages/method.md`, `lead.md`, `owner.md`, `block.md`; `core/templates/records/top-page.md`, `stream.md`; `core/scripts/lib/records.mjs` (`readBrief`, `readStream`, `readTopPage`, `TURN_LABELS`); `core/scripts/lib/gate.mjs` (`ruleAhead`, `ruleOneWriter`, `ruleWorktrees`, `ruleTrail`, `ruleSound`); `core/scripts/lib/landing.mjs` (`statusEdits`); `core/scripts/lib/land-forms.mjs` (`landPiece`); `core/scripts/lib/words.mjs`; `core/scripts/status.mjs`; `core/scripts/lib/pages.mjs`. Tests: `core/scripts/test/records.test.mjs`, `report.test.mjs`, `gate.test.mjs`, `land.test.mjs`.
