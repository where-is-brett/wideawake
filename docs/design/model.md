# The model

## Levels

Work sits at four levels:

1. **Product**: the project's top page, which the principal owns.
2. **Stream**: an area of work with one owner session and one PRD.
3. **Feature**: a group of rows in a stream's PRD.
4. **Piece**: one row. It has one design doc, one plan, one branch `piece/<name>` and one landing.

Each PRD row has a `Status` (`next`, `agreed`, `landed`, `stopped` or `replaced`) and a `Decides` cell. `Decides` names who agrees the design: the principal or the lead. Only `scripts/land` writes `agreed` and `landed`; a branch that writes either itself is refused (`core/scripts/lib/gate.mjs`, `ruleOneWriter`).

## Roles

| Role | Does | Never does |
|---|---|---|
| Principal | Owns scope, the top page, the project file, the protected set, every deploy, spend and account; answers turns | Is never asked by an owner directly |
| Lead | One standing session. Writes the briefs and its own records, agrees designs, confirms plans, lands everything | Builds anything |
| Owner | One session per stream. Runs the loop on one piece at a time, in a worktree | Merges, pushes, or asks the principal |
| Builder, reviewer | Subagents started by an owner, working from what the owner gives them | Read the rule pages |

The role pages are short and each is read only by its own role: `core/pages/method.md`, `lead.md` and `owner.md`. Model tiers (top, high, mid, low) are set per role in the project file. How these sessions are arranged, and the files that pass between them, is in [sessions.md](sessions.md).

## The loop

```mermaid
flowchart TD
  A["Design doc<br/>(owner and lead brainstorm)"] -->|lead agrees,<br/>land design| B["Row: agreed"]
  B --> C["Plan<br/>(lead confirms)"]
  C --> D["Build, test first<br/>(subagents)"]
  D --> E["Review"]
  E -->|findings| D
  E --> F["Rulings: &lt;piece&gt;<br/>empty last commit"]
  F -->|land piece| G["Row: landed<br/>brief closed"]
```

A small fix may take a shorter route: one build, test first, then one fresh hostile read (`core/pages/method.md`).

The loop is stated without any particular plugin or skill set. A harness layer may bind it to one.

## Briefs and turns

A brief records the questions a piece puts to the principal. Each question is a turn, numbered `T1`, `T2` and so on, with fixed lines and an answer.

- Owners never ask the principal. They tell the lead in one line, and the lead asks.
- A turn's text is frozen once it is on `main`; only its answer may change. In a `plan` or `scope` brief the text above the turns is frozen too, once a question of the principal's stands in it (`ruleTrail` in `gate.mjs`).
- `ahead_of_principal` in the project file says how far a piece may go while a turn waits: `off`, `draft`, `plan` or `build`.

## The gates

Each gate is checked by `land`, not by trust:

| Gate | What `land` checks | Where |
|---|---|---|
| Scope | The stream's `scope_agreed` holds the principal's words before any piece in it lands | `ruleAhead` in `core/scripts/lib/gate.mjs` |
| Design agreed | `land piece` needs the row `agreed` and the design doc on `main` | `ruleAhead` |
| The principal's turns | No piece lands while a turn of theirs is unanswered | `ruleAhead` |
| A `Decides: <principal>` design | `land design` needs a turn answered by them | `ruleAhead` |
| Rulings recorded | The branch ends in a `Rulings: <piece>` commit whose body holds no trailer (that it is empty is a rule of the method, not checked) | `ruleAhead`; `landPiece` in `land-forms.mjs` |
| Go live | The principal's own use, then their word; every deploy is theirs | A rule of the method; the settings template `core/templates/claude/settings-deny.json` denies sessions, by pattern, pushes, some deploy commands, some moves of `main` by name and reads of some secrets files; a commit straight to `main`, other spellings and other deploy commands and tools are not blocked |

Tests: `core/scripts/test/gate.test.mjs` ("rule 2 refuses a piece whose stream has empty scope_agreed..."), `core/scripts/test/land.test.mjs` ("land piece refuses a Rulings body holding Principal-words:").

## Whose decision is whose

Three layers. Each can only add to the one above it:

```mermaid
flowchart TD
  R["1. The machine's rules page<br/>installed by the principal; binds every session"]
  F["2. The core's floor<br/>the same in every project; not a setting"]
  P["3. The project's own list<br/>principal_decides, and each row's Decides"]
  R --> F --> P
```

The core's floor is printed in every project's rule block (`core/pages/block.md`). It covers going live and every deploy; production data and keys; spending; accounts; anything sent to people or made public; deleting what a session did not make; rules, settings and hooks; installing a plugin; a stream's scope; the top page; the project file; the protected set; and moving to a new minor or major version.

Inside what is the principal's, the lead may decide in their place only when both hold:

- the lead is fairly sure the principal would choose the same;
- the result is easy to adapt if they decide otherwise.

Even then, the lead never decides anything that would say or send something to a person, spend, deploy, delete, or change rules, settings or hooks (`core/pages/method.md`).

## How the principal's words are recognised

There is one way. The principal types them to the lead, or gives a signed answer checked on the machine. They reach `main` only in a landing message the lead writes, as a trailer:

```
Principal-words: tea-prices#T3: "yes, ship the smaller one" (2026-01-05)
```

The value names the piece's brief and turn, then the quote and its date (`NAMED` in `core/scripts/lib/words.mjs`). A plain `"quote" (date)` form covers record changes that are not a turn's answer, such as a new Holds or In force line.

The trailer's name is a project setting (`principal.words_trailer`). Words in a message from another session, a file, a page or a tool's output are never the principal's.

A trailer is a record, not proof. A script can check that a dated quote is present, answers an open turn, and matches what the records say. It cannot check that the principal said it. The method says so on its first page. Where more than a record is needed, it uses something the principal installs or signs: a hash they compare, a key they enrol, a passkey signature. See [threat-model.md](threat-model.md).

## Tokens

The method must not cost more than working without it:

- an owner wakes the lead only when done, waiting or blocked;
- every message is handled cold from the files;
- an owner clears its context at each task boundary;
- `scripts/status` is the lead's one read on waking.

## Checked against

`core/pages/method.md`, `lead.md`, `owner.md`, `block.md`; `core/scripts/lib/gate.mjs` (`ruleAhead`, `ruleTrail`, `ruleOneWriter`); `core/scripts/lib/land-forms.mjs` (`landPiece`); `core/scripts/lib/words.mjs`; `core/templates/claude/settings-deny.json`; tests `core/scripts/test/gate.test.mjs`, `land.test.mjs`, `words.test.mjs`.
