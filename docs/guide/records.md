# The records: exact formats

For Wideawake 0.2.0. The files a landing reads: one example of each that parses, what each part is, and the refusals met most. Sessions write these files; read this page when you write one yourself, or when a landing refuses one. What they are for is on [the concepts page](concepts.md); [the worked first piece](first-piece.md) shows them landing.

All the examples are one made-up project, a tea stand whose principal is Sam. Its scope and answers are not those of the worked first piece. A test reads them, and the [templates](#templates), with the code a landing uses.

## Rules for every record

- **Place.** The records sit under `docs/product/`, design docs under `docs/superpowers/specs/`, plans under `docs/superpowers/plans/`, unless `wideawake.yaml` says otherwise (`records:`).
- **Front matter** is the block between the two `---` lines at the very top, one `key: value` a line. Every key shown is needed, even when its value is empty; only a brief's `milestone` may be left out. No other key is allowed.
- **Title.** Next comes one `# ` title. A question in a piece's brief can be answered with a tap on the phone, which is [not offered yet](answering.md), only when that title is the brief's name, such as `# Opening hours` for `opening-hours`.
- **Headings.** The `## ` headings are fixed: all of them, each once, in the order shown, even with nothing under them.
- **Your name.** Where an example says `Sam`, write the name that `wideawake.yaml` gives as `name:` under `principal:`, spelled the same.
- **A date** is `2026-12-17`. **A name** (of a stream, piece, brief or milestone) is lowercase words and digits joined by single hyphens, and is also the file's name.
- **A quoted answer** is `Sam, "<the exact words>", <date>`. It stands only where this page says it may.
- **A source** ends a line, in brackets: a design doc in the specs folder, `(specs/<file>.md)`; the principal's words, `(Sam, "<words>", <date>)`; the lead's decision, with no words, `(lead, <date>)`; or a line kept from older records, `(was history/<file>#<id>)`.
- **No HTML comments**, in any record.

To check your files before landing them, run `scripts/status --check`: it prints every problem, one a line, and changes nothing. On `main` it also says that `status.json` and `status.md` differ from a fresh run while an edit has not landed; the landing rewrites both.

"Needs an answer" below means: the question is on `main` first, then the principal answers, then one landing carries the answer and the change, with the answer in its message, `Principal-words: <brief>#T<n>: "<words>" (<date>)`. "An answer to a plan question" is one in a brief of kind `plan`.

### When a landing refuses

`land` prints one line: `land: refused: `, then in most cases the file's path, then what is wrong, with `(and 2 more)` when there are others. The tables on this page leave out that start and that end. A `<word>` in them stands for any text. Refusals about the principal's words, dates and comments are in [the set-up guide's list](set-up.md#when-something-refuses). These can come from any record:

| You see | Do |
|---|---|
| `front matter key "<key>" is missing` | Put the key back, with an empty value if there is none |
| `front matter key "<key>" is unknown` | Take it out |
| `front matter "brief" is "<value>", not the file name "<name>"` | Make the two the same. A stream's page and a milestone page have the same rule |
| `section "<heading>" is missing` | Put the `## ` heading back, spelled as shown; it may stand empty |

## The top page

`docs/product/product.md`:

```markdown
# Tea stand

## What it is
A tea stand's website.

## Destination
For people who pass the stand, and for Sam.
A visitor sees each drink, its price and the opening hours, and orders a cup before they queue.
It never takes a payment.

## Roadmap
### Now
- prices-shown: A visitor reads today's prices and hours on the site
### Next
- first-order: A visitor orders one cup and the stand sees it
### Later
- Loyalty cards

## Holds for every stream
- Prices are in whole pence. (specs/2026-12-17-price-list-design.md)
- The site never stores a card number. (Sam, "Never keep a card number.", 2026-12-17)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| prices | The price list and the hours; `site/` | `docs/product/streams/prices.md` |

## What is Sam's
Going live, and anything that costs money.
```

It has no front matter. The lead writes it and lands it with `land pages`.

| Part | What it is | When it may change |
|---|---|---|
| Destination | Who it is for, what they can do, what it never does. At most 100 words. May be left out | Needs an answer to a plan question that settles `destination` |
| Roadmap | The three `### ` headings, in order. Now and Next lines are `- <milestone>: <title>`, with at most one under Now; Later lines are `- ` and free text. At most 200 words. May be left out | Needs an answer to a plan question that settles `roadmap`, or that finishes a milestone |
| Holds for every stream | One `- ` line for each rule, ending in its source | A new line ending in the principal's words needs those words, new to `main`, in the landing's message. Removing one needs an answer to a plan question; so does rewording one, and the new line ends in that new answer, not the old words. Any other line: needs an answer to a plan question |
| Streams | One row for each stream's page, with the header shown. Its Summary need not be the page's `summary` | Needs an answer to a plan question. A new row and its page land together |
| What it is, What is Sam's | Free text. The second heading carries your principal's name | Needs an answer to a plan question |

The page holds at most 800 words, not counting Destination and Roadmap. In all three limits a mark standing alone, such as `-` or `|`, counts as a word.

| You see | Do |
|---|---|
| `Holds for every stream: line <n> has no source at its end` | End the line with a [source](#rules-for-every-record) |
| `stream "<stream>" has no file <path>` | Land the stream's row, with its answer, and its page together |
| `has <n> words; the limit is 800` | Move detail into a stream's page or a design doc |

## A stream's page

`docs/product/streams/prices.md`:

```markdown
---
stream: prices
summary: The price list and the hours
state: active
scope_agreed: Sam, "The price list and the hours, nothing else.", 2026-12-17
---

# Prices

## State
The price list has landed, 2026-12-17. The opening hours are next.

## What it is
What a visitor reads before they queue.

## Not in this stream
Orders.

## Needs from other streams
Nothing.

## In force
- `site/prices.html` lists each drink and its price. (specs/2026-12-17-price-list-design.md)

## Features

### Front page
Why: Customers want to know what a cup costs, and when, before they queue.
State: The price list has landed, 2026-12-17
Live:

| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |
|---|---|---|---|---|---|---|---|
| price-list | landed | lead | | lead, 2026-12-17, b86fcbd | `docs/superpowers/specs/2026-12-17-price-list-design.md` | `docs/superpowers/plans/2026-12-17-price-list.md` | |
| opening-hours | next | lead | price-list | | | | |
```

The stream's owner writes it on their branch. The lead edits it on `main` with `land pages`, but only while no branch of that stream holds work that is not on `main`.

| Part | What it is | When it may change |
|---|---|---|
| `stream`, `summary` | The file's name; one line | `stream` never; `summary` at any time |
| `state` | `proposed`, `active`, `paused` or `done` | At any time |
| `scope_agreed` | Empty, or the principal's answer, quoted. Nothing of a piece lands while it is empty | The first time, with the answer to a scope question (one landing may ask and answer it), or to a plan question that settles `scope <stream>`. After that, needs an answer to a new question in the stream's scope brief |
| State | Free text with at least one date. Status calls the page stale when the last one is older than the stream's last landing | At any time |
| What it is, Not in this stream, Needs from other streams | Free text, or nothing | At any time |
| In force | One `- ` line for each thing that holds now, ending in its source | At any time, but for a line ending in the principal's words: the rule is the one for Holds on the top page, with the answer in this stream's scope brief or one of its pieces' briefs |
| Features | One `### ` heading for each feature, and nothing before the first | At any time, but once a piece's brief is on `main`, the piece stays under its feature, and the feature keeps its key |

A feature has the lines `Why:`, `State:` and `Live:`, then one table with the header shown. `Why:` is never empty and `State:` ends with a date. `Live:` is empty, or quotes the answer that let it go live; that needs the `go_live` extra on. A brief names a feature by its key, the heading in lower case with hyphens: `Front page` is `front-page`.

One row is one piece. The cells:

| Cell | What it is | Who writes it, and when |
|---|---|---|
| Piece | A name no other piece has | The owner or the lead, once |
| Status | `next`, `agreed`, `landed`, `stopped` or `replaced` | The owner or the lead writes `next`. Only `scripts/land` writes `agreed` and `landed`. By hand, `next` or `agreed` may become `stopped` or `replaced`, and `landed` may become `replaced`; in the same landing, take out each In force or Holds line whose source is that piece's design doc, or give it another source. A row that has a brief or is past `next` is never deleted: set it to `stopped` |
| Decides | `lead`, or the principal's name: who agrees the design. With the principal's name, the design lands only once a question in the piece's brief holds their answer | The owner or the lead. Moving it from the principal to the lead needs an answer in the piece's brief or the stream's scope brief |
| After | Pieces of any stream that come first, with commas between, or empty | The owner or the lead |
| Agreed | Who agreed the design, the day and the commit | Only `scripts/land` |
| Design doc | The doc's path. Leave it empty until the file exists | The owner, on the piece's branch. Fixed once the design is agreed |
| Plan | The plan's path. Leave it empty until the file exists | The owner |
| Replaces | Pieces this one replaces, each with the status `replaced`, or empty | The owner or the lead |

| You see | Do |
|---|---|
| `is not in the Streams table of <page>` | Land the stream's row, with its answer, and its page together |
| `feature "<feature>": "State:" must end with a date` | End the line with the date, and no full stop |
| `feature "<feature>": row on line <n> has <m> cells, expected 8` | Keep all eight cells, the empty ones too, with a `\|` at both ends |
| `feature "<feature>": piece "<piece>": design doc "<path>" does not exist` | Leave the cell empty until the doc is there, then land the two together |
| `In force: line <n> has no source at its end` | End the line with a [source](#rules-for-every-record) |
| `line <n> has a Sam value outside Holds or In force sources, scope_agreed and Live` | Say it in your own words there; quote the principal only in those four places |
| `In force: "<line>" cites <path>, whose piece "<piece>" is <status>` | Take the line out, or give it the source that holds now |
| `<page> belongs to <branch>, which has work that is not on main` | Make the change on that branch, or wait until it has landed |
| `the row of <piece> is set to <status>, which only scripts/land writes` | Put the status back; `land design` and `land piece` change it |

## Briefs

A brief carries questions, called turns. The lead writes it and lands it with `land pages`. Every piece needs one before its design can land, even with nothing to ask. No brief is ever renamed or deleted.

| `kind` | The file's name | `stream` | `feature` | `piece` |
|---|---|---|---|---|
| `piece` | `<piece>.md` | The piece's stream | The feature's key | The piece |
| `scope` | `scope-<stream>.md` | The stream | Empty | Empty |
| `plan` | Any name | Empty | Empty | Empty |

Two more kinds are read only while their extra is on in `wideawake.yaml`: `matter`, a question outside any piece (`matter_briefs`), and `go-live`, which names the stream and the feature going live (`go_live`). They have the same shape.

A piece's brief, with one open question:

`docs/product/briefs/opening-hours.md`:

```markdown
---
brief: opening-hours
kind: piece
stream: prices
feature: front-page
piece: opening-hours
milestone: prices-shown
state: open
updated: 2026-12-18
---

# Opening hours

## Where this sits
Prices, the front page, after the price list.

## What it is for
The front page says when the stand is open.

## Turns

### T1: Does the page say when the stand is closed?
- Needs: Sam
- Options: the opening hours only; the closed days too
- Proposed: the opening hours only
- Basis: sourced: the notice at the stand, which lists only the hours
- If otherwise: each closed day gets its own line
- Meanwhile: the design is written; nothing of the piece lands
- Asked: 2026-12-18
- Answer:
```

A scope brief, answered:

`docs/product/briefs/scope-prices.md`:

```markdown
---
brief: scope-prices
kind: scope
stream: prices
feature:
piece:
state: open
updated: 2026-12-17
---

# Scope of prices

## Where this sits
The first stream of the tea stand's site.

## What it is for
Agreeing what the prices stream covers.

## Turns

### T1: What does the prices stream cover?
- Needs: Sam
- Options: the price list only; the price list and the hours; prices and orders
- Proposed: the price list and the hours
- Basis: guess
- If otherwise: change the scope later, with a new question
- Meanwhile: nothing starts
- Asked: 2026-12-17
- Answer: Sam, "The price list and the hours, nothing else.", 2026-12-17
```

A plan brief. The first answer adopts the text under "What it is for", so the top page then says the same words. The second question, still open, lets two protected files change:

`docs/product/briefs/tea-stand-plan.md`:

```markdown
---
brief: tea-stand-plan
kind: plan
stream:
feature:
piece:
state: open
updated: 2026-12-18
---

# The tea stand's plan

## Where this sits
Set-up of the tea stand's site.

## What it is for
For people who pass the stand, and for Sam. A visitor sees each drink, its price and the opening hours, and orders a cup before they queue. It never takes a payment.
Roadmap: Now - prices-shown: A visitor reads today's prices and hours on the site; Next - first-order: A visitor orders one cup and the stand sees it; Later - Loyalty cards.

## Turns

### T1: Is this the plan?
- Needs: Sam
- Options: yes; change it
- Proposed: yes
- Basis: guess
- If otherwise: change the plan
- Meanwhile: nothing is built
- Asked: 2026-12-17
- Settles: destination, roadmap
- Answer: Sam, "Yes, that is the plan.", 2026-12-17

### T2: Should each landing run the stand's tests?
- Needs: Sam
- Options: yes; not yet
- Proposed: yes
- Basis: sourced: test/prices.test.mjs, which no landing runs today
- If otherwise: the owner runs the tests by hand before each landing
- Meanwhile: the pieces go on
- Asked: 2026-12-18
- Protected: wideawake.yaml; CLAUDE.md
- Answer:
```

| Part | What it is | When it may change |
|---|---|---|
| `brief`, `kind`, `stream`, `feature`, `piece` | As in the table above; `brief` is the file's name | Never |
| `milestone` | In a piece's brief only, and may be left out: a milestone's name, or `none` for a repair or clean-up. Once there is a roadmap, status warns when the line is left out or its milestone has no page | At any time |
| `state` | `open` or `closed`. A closed brief never changes again | `land piece` closes a piece's brief. The lead closes the others by hand, but leaves a scope brief open: a later scope question goes in it |
| `updated` | The date of the last change | With each change |
| Title, Where this sits, What it is for | At most three lines under each heading | In a `piece` brief, at any time. In a `plan` or `scope` brief, not once a question for the principal is on `main`: for other text, close a plan's brief and start another, or ask a new question in the scope's |
| Turns | The questions, and nothing before the first | While the brief is open, add new ones at the end |

### A turn

The heading is `### T<n>: <question>`, numbered T1, T2 and so on with no gap. Each line below is one line, however long, in this order. Once a turn is on `main`, only its `Answer:` may change.

| Line | What goes in it |
|---|---|
| `- Needs:` | Who answers: the principal's name, or `lead` |
| `- Options:` | The answers to choose from |
| `- Proposed:` | The one you would pick |
| `- Basis:` | `guess`, or `sourced: <where>` |
| `- If otherwise:` | What happens if the answer is another |
| `- Meanwhile:` | What goes on, or stops, until the answer |
| `- Asked:` | The date. A question for the principal that lands with no answer carries the day it lands: the day in the project's `time_zone`, or, when none is set, any date that is today somewhere on Earth. A `time_zone` the system does not know is [refused](set-up.md#when-something-refuses) |
| `- Protected:` | Only when the answer lets [protected files](concepts.md#the-protected-set) change: their paths, with `; ` between. A folder ends in `/`. One landing names the answer in its message, changes every path named and closes the brief. Ask about `wideawake.yaml` in a plan brief, never in a piece's |
| `- Settles:` | Only in a plan brief, for the principal: what the answer decides, with `, ` between, from `destination`, `roadmap`, `scope <stream>`, `accept <milestone>` and `drop <milestone>`. No space after the last |
| `- Answer:` | Empty until answered. Then the quoted answer; or `lead, <date>`, for a question the lead answers; or `void, <date>`, for one no longer needed |

A question for the principal takes `void` only in the landing that records their new answer to an earlier question of the same brief, and never `lead`.

The question for an upgrade is printed by `plan-upgrade` and landed as printed: do not write or reword it ([upgrading](upgrade.md)). Begin no other question with "Run Wideawake", "Take the files Wideawake" or "Move this project from Wideawake" and a version. It is taken for an upgrade's, and every other landing refuses its answer: `<brief>#T<n> asks a move, and only land upgrade uses its answer`. Then ask it again in a new brief, in other words.

Some of these questions can be answered with a tap on a phone, once that is set up: [which ones](answering.md#10-what-the-phone-does-not-take).

| You see | Do |
|---|---|
| `piece "<piece>" has no row in stream "<stream>"` | Land the piece's row first, or both together |
| `piece "<piece>" is not under feature "<key>" in stream "<stream>"` | Write the feature's key, such as `front-page`, not its heading |
| `turn T<n>: the line "- <line>:" is missing` | Put the line back |
| `turn T<n>: line <m> is not one of its lines` | Join a wrapped line into one. Take out any other text |
| `turn T<n>: Basis must be "sourced: <where>" or "guess"` | Write one of the two, and nothing after `guess` |
| `turn T<n>: Answer is not empty, a Sam value, "lead, <date>" or "void, <date>"` | Write one of those forms. "A Sam value" is a [quoted answer](#rules-for-every-record) |
| `turn T<n> is changed or removed (only its Answer may change)` | Put the turn back as it is on `main`, and ask in a new one |
| `line <n> is text before the first turn` | Move it under "What it is for", or into the question |
| `<brief> is a closed brief and is changed, renamed or deleted` | Put it back, and use a new brief |

## A milestone page

`docs/product/milestones/prices-shown.md`:

```markdown
---
milestone: prices-shown
accepted:
dropped:
---

# A visitor reads today's prices and hours on the site

## Path
A visitor opens the site, reads the prices, reads the hours.

## Legs
| Stream | Leg |
|---|---|
| prices | The price list, the hours and the proof |

## Joins
None: one leg.

## Proof
A test opens the page and finds each drink, its price and the hours, built by `prices`.

## Unknowns
None open.

## Check
2026-12-17, round 1: eight of eight yes.

## Result

## Review
```

Only the lead writes it, with `land pages`. For a milestone under Next it may wait until that milestone is prepared. What goes under each heading, and when, is on [the planning page](../../core/pages/planning.md#the-records); the reader asks only for the headings and the Legs table.

| Part | What it is | When it may change |
|---|---|---|
| `milestone` | The file's name, which is also its name on the roadmap | Never |
| `accepted`, `dropped` | Empty. At its end, one of them quotes the principal's answer | Once, with an answer to a plan question that settles `accept <milestone>` (while it stands under Now) or `drop <milestone>` (under Now or Next). The same landing takes its line off the roadmap and, if it stood under Now, moves the first Next line up to Now word for word. It changes nothing else there |
| The title | The same words as its roadmap line | With the roadmap |
| Legs | One row for each stream's part, with the header shown | At any time |
| The rest | Free text, or nothing | At any time |

| You see | Do |
|---|---|
| `Legs: there is no table` | Put the table back; with no legs yet, its two header lines alone |
| `<key> is neither empty nor a Sam value` | Write the principal's answer as a quoted answer, or leave it empty |
| `Roadmap: milestone "<milestone>" is under <heading> and its page <path> is finished` | Take its line off the roadmap in the same landing, as in the table above |

## A design doc and a plan

`docs/superpowers/specs/2026-12-17-price-list-design.md`:

```markdown
# Price list: design

**Why.** Customers want to see what a cup costs before they queue.

**What is built.** A static page, `site/prices.html`, lists each drink and its price. Prices live in `site/prices.json`, in whole pence.

**How it is checked.** A test checks that every price is a whole number above zero.

**Not here.** Opening hours, and orders.
```

`docs/superpowers/plans/2026-12-17-price-list.md`:

```markdown
# Price list: plan

Design: `docs/superpowers/specs/2026-12-17-price-list-design.md`

1. Write `test/prices.test.mjs`: every price is a whole number above zero. Run it; it fails.
2. Write `site/prices.json` and `site/prices.html`. Run the test; it passes.
```

No rule reads the text of either. What a landing asks of them:

- **A design doc** is a plain file in the specs folder, new to `main`, and named in its piece's row and no other. Put it directly in that folder, or no source can cite it. Once on `main` it never changes: a new design is a new piece.
- **A plan** exists if a row names it.

The four headings of the example are advice, not a rule: the lead agrees the design and the reviewer checks the build against it, so both need to see why, what, how it is checked and what is left out. The date in the file's name is a habit.

| You see | Do |
|---|---|
| `land design <piece>: the stream's scope_agreed is empty` | Agree the [scope](first-piece.md#1-agree-the-streams-scope) first |
| `land design <piece>: turn T<n> of its brief waits on Sam` | Land the principal's answer first. `land piece` says the same |
| `land design <piece>: the row says Decides: Sam and its brief has no turn answered by Sam` | Ask them in the piece's brief, and land the answer |
| `land piece <piece>: the row is "next", not agreed` | Land the design first, with `land design` |
| `land piece <piece>: the branch does not end in a "Rulings: <piece>" commit` | Add [that commit](first-piece.md#6-close-the-branch-with-its-rulings) last |
| `<path> is a spec on main and is changed, renamed or deleted` | Put it back as it is on `main`; write a new design doc for a new piece |

## Templates

Copy one, then fill in every `{{blank}}`; check with `scripts/status --check`.

| Copy | To | Then |
|---|---|---|
| [Top page](../../core/templates/records/top-page.md) | `docs/product/product.md` | `init` has already made yours. Destination and Roadmap are not in it: add them, when you have a plan, as in the example |
| [Stream's page](../../core/templates/records/stream.md) | `docs/product/streams/<stream>.md` | Add its row to the top page in the same landing, which needs an answer |
| [Feature and piece row](templates/feature.md) | Under `## Features` in the stream's page | Land it before the piece's brief, or with it |
| [Piece brief](templates/piece-brief.md) | `docs/product/briefs/<piece>.md` | Take out the turn if there is nothing to ask, and the `milestone:` line if there is no roadmap. A `Protected:` line, when needed, goes after `Asked:` |
| [Scope brief](templates/scope-brief.md) | `docs/product/briefs/scope-<stream>.md` | |
| [Plan brief](templates/plan-brief.md) | `docs/product/briefs/<brief>.md` | Take out the `Scopes:` line if the question settles no scope |
| [Milestone page](../../core/templates/records/milestone.md) | `docs/product/milestones/<milestone>.md` | Add a row to Legs for each stream |
| [Design doc](templates/design-doc.md) | `docs/superpowers/specs/<date>-<piece>-design.md` | Name it in the piece's row |
| [Plan](templates/plan.md) | `docs/superpowers/plans/<date>-<piece>.md` | |

Most blanks are the part of the same name in the tables above. The others:

| Blank | What goes in it |
|---|---|
| `principal`, `project` | As in `wideawake.yaml` |
| `date` | Today |
| `stream`, `piece`, `brief`, `milestone` | The name, as in the file's name |
| `feature`, `feature_key` | The feature's heading, and its key |
| `stream_summary`, `what_it_is`, `title`, `question`, `why` | One line |
| `streams_dir` | `docs/product/streams/` |
| `options`, `proposed`, `basis`, `if_otherwise`, `meanwhile`, `settles` | As in [a turn](#a-turn) |
| `where_this_sits`, `what_it_is_for` | One to three lines |
| `destination`, `roadmap`, `scopes` | One line each: the text the answer adopts, as in the plan brief above, with `; ` between the milestones under one heading. `scopes` is `<stream> - <what it covers>.` for each stream |
| `what_is_built`, `how_it_is_checked`, `not_here` | A few sentences |
| `failing_test`, `build` | The first two steps. Add more as you need |
