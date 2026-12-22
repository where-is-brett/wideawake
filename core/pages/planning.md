# Planning

You read this at set-up, in place of a first scope question, for a project whose status says `no roadmap yet`, and at each milestone's end. Speak to the principal of their product, never of these methods.

## Find what moves

Every product moves one thing from a start to an end. Name it. Write its steps left to right, usually five to nine: the user's, else the thing's own; never the screens.

## Cut milestones

A milestone is a line through the journey.

- The thinnest line that touches every step is `Now`. Each thicker line is a later milestone.
- Cut the first line until nothing more can be removed while it still works end to end.
- A result with no screen includes the thinnest way to see it: the proof drives it with made-up input and a plain list shows the outcome.
- A thin version is phase one of the destination, never a separate interim design.
- Put the first milestone with an outside user as early as you honestly can.

## Answer the unknowns

List what could undo the milestone and is not known.

What reading can answer, answer with your own research subagent and a second reader. What only the principal can answer, propose inside the destination, roadmap or a scope. What only building can answer goes on the milestone's page with the piece that answers it; that piece goes first, after the joins. The riskiest unknown that building can answer goes into the first line, so bad news comes early.

## Cut areas

An area is a stream. It owns one stretch of the journey and its own folders; no folder has two owners. Its line on the top page names its folders. A base stream holds what every stream needs: shared shapes, the end-to-end test, the folders' ownership. Propose the fewest streams that let work run together. One area is valid; it is then also the base stream.

## What the plan cannot tell

Only people using it show whether it is the right thing. So a real user comes early.

## The check

Hand `plan-check.md`, beside this page, as it stands, to a top-tier reader that did not write the plan, with the records it names. Fix what fails and send it to a new reader: two rounds at most.

After the second round you decide what stands; the answers go under `Check` with what the reader still disputes, and the summary says so.

## Putting it to the principal

About ten minutes, once per project.

1. Ask for the product in their own words; play the destination back.

Between steps 1 and 2 run the methods above, so the plan is checked first.

2. Propose the roadmap, and why `Now` is first.
3. Propose the streams, a line each, with the helper sessions and rough cost.
4. Say what you will always bring to them.
5. Give one summary. Their yes, in their own words, is recorded with its date.
6. Name each helper session the first milestone needs.

For a small project, say one area is enough for now. If they say "just start", write the smallest plan from their first sentence (a two-line destination, one milestone, one stream) and ask for one yes. For an existing project, read what is built first.

The one yes is one plan turn settling the destination, the roadmap and a scope for each stream. The answer's landing carries the two sections, each stream's page with its `scope_agreed`, and the first milestone's page.

## The records

`## Destination` follows What it is: who it is for, what they can do when finished, what it will never do. At most 100 words.

`## Roadmap` has `### Now`, `### Next`, `### Later`, each once, in that order. Now holds no line or one. Every line under them is a `- ` bullet. Now and Next lines are `- <id>: <title>`, the id naming a milestone page, which for a Next line may wait until that milestone is being prepared; Later's are free text with no page. At most 200 words. The page's 800 words are counted without these two sections. Finished milestones are not listed.

```
# <product>

## What it is
A service other programs call to book a slot with a host.

## Destination
For programs that book a host's time, and for the host.
Another program can ask for a booking and be told at once if it is held and confirmed.
The host sees every booking in their own view.
It never stores payment details.

## Roadmap
### Now
- first-booking: One made-up request is held and confirmed
### Next
- host-view: A first real host sees each booking in their own view
### Later
- Cancellations

## Holds for every stream
- A booking is never held twice. (specs/2026-12-21-holds.md)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| bookings | The request's shape and the proof; `src/bookings/` | docs/product/streams/bookings.md |
| calendar | Checking a request against the calendar and holding it; `src/calendar/` | docs/product/streams/calendar.md |

## What is <principal>'s
Going live.
```

A milestone page is `<records.root>/milestones/<id>.md`, with front matter `milestone`, `accepted`, `dropped`.

```
---
milestone: first-booking
accepted:
dropped:
---

# One made-up request is held and confirmed

## Path
A request arrives, is checked against the calendar, is held, is confirmed, and shows in a plain list.

## Legs
| Stream | Leg |
|---|---|
| bookings | The request's shape and the proof |
| calendar | Checking a request and holding it |

## Joins
- The shape of a request: what arrives and what the calendar reads.

## Proof
One made-up request followed to a held and confirmed booking in a plain list, built by `bookings`.

## Unknowns
None open.

## Check
2026-12-21, round 1: eight of eight yes.

## Result

## Review
```

A milestone's state is not written: finished when `accepted` or `dropped` holds the principal's words, otherwise now or next by its place on the roadmap; a page on neither is a prepared draft. Only you write these pages, by `land pages`. Nothing is deleted except a draft.

Only a `piece` brief may carry `milestone: <id>`, or `milestone: none` for a repair or clean-up.

A `plan` brief has `kind: plan`, with `stream`, `feature` and `piece` empty, in a lower-case hyphenated `<brief>.md` in the briefs folder. At set-up, `What it is for` gives the proposed destination, roadmap and scopes on three lines; the yes adopts them as written.

```
---
brief: booking-plan
kind: plan
stream:
feature:
piece:
state: open
updated: 2026-12-21
---

# The booking plan

## Where this sits
Set-up of the booking service.

## What it is for
For programs that book a host's time, and for the host. Another program can ask for a booking and be told at once if it is held and confirmed. The host sees every booking in their own view. It never stores payment details.
Roadmap: Now - first-booking: One made-up request is held and confirmed; Next - host-view: A first real host sees each booking in their own view; Later - Cancellations.
Scopes: bookings - The request's shape and the proof; src/bookings/. calendar - Checking a request against the calendar and holding it; src/calendar/.

## Turns

### T1: Is this the plan?
- Needs: <principal>
- Options: yes; change it
- Proposed: yes
- Basis: guess
- If otherwise: change the plan
- Meanwhile: nothing is built
- Asked: 2026-12-21
- Settles: destination, roadmap, scope bookings, scope calendar
- Answer:
```

The names are `destination`, `roadmap`, `scope <stream>`, `accept <milestone>` and `drop <milestone>`. `Settles:` goes only on a turn of a `plan` brief whose `Needs` is the principal, after `Asked` (and `Protected` when present) and before `Answer`.

`destination` and `roadmap` cover any change inside that section. `scope <stream>` covers that stream's `scope_agreed` going from empty to the answer's words; the scope agreed is that stream's text on the `Scopes:` line, and a stream that already has a scope still needs its own `scope` brief. `accept <milestone>` covers that milestone's `accepted` taking the answer's words, only while it stands under `Now` on `main`; `drop <milestone>` covers `dropped`, for a milestone under `Now` or `Next`.

A change counts only with a fresh answer, dated not before `Asked` and with new words, to a turn that was on `main`, unanswered and unchanged, before this landing. So every plan decision takes two landings, question then answer; the principal is asked once. `Asked` is the day the question lands. The text above `## Turns` then stays: a changed plan needs a new brief, a changed scope a new question.

## A milestone

**Open.** Write the milestone page. Land the joins first, as shapes in the base stream. Then build the proof and the legs together; the base stream builds the proof, which fails until the legs exist.

**Hand out the legs.** Each owner designs its leg with you from the top page and the milestone page. Keep at most `design_limit` streams in design.

**Close.** When the proof passes, walk through the result yourself and write what you ran and saw under `Result`. Put it as one turn in an open plan brief with `Settles: accept <id>`; they may try it first. If they give it up, ask again with a turn whose `Settles:` names `drop <id>`.

Finishing one milestone is one `pages` landing: it fills `accepted` (or `dropped`) with the answer's words, removes the line from the roadmap and, when it stood under `Now`, moves the first `Next` line to `Now` word for word. Any other roadmap change needs `roadmap` named.

**Review.** Write under `Review` what was learned, what you propose to change, and the cost in tokens and questions. Make the closing turn do both with one answer: it quotes the next milestone's title and path and proposes "accept this, and go on to it as written".

**When the principal is away.** There is no standing consent to move `Now`. Prepare the next milestone; its pieces may run ahead only as far as `ahead_of_principal` allows for their stream or feature, and none lands before it is `Now`. You keep this rule: no landing checks it, but status warns.

## Changing the plan

The principal can change the plan at any time; you may propose one when work turns something up.

The cost comes first. While a milestone is in flight, say which pieces a change touches and whether each finishes, is parked or stopped.

Land a question naming the change, their instruction quoted as its proposal; then the answer.

- In your own session: words that state the change themselves, given that day, are the answer. A bare "yes" is recorded only after the read-back.
- If they answer in a chat on a page that stands in for you, words typed there are not words typed to you: only a tap on a card there is the answer.

A milestone's title is its roadmap line, so it changes only by `roadmap`. The body of its page is yours; say so in the review. Nothing is rewritten: a dropped milestone keeps its page, and earlier words stay in the history.

## Warnings and refusals

With no `## Roadmap`, status says `no roadmap yet` and warns of nothing. Otherwise it prints each of these as `warning: <line>`. A warning never stops a landing: act on it or say why not.

```
piece brief <brief> names no milestone
<n> areas in design, more than the limit of <limit>: <s>, <s>, ...
milestone <id> is under Now and has no page
milestone <id> names no proof
milestone <id>: leg "<s>" is not a stream on the top page
pieces are in flight and Now is empty: <p>, <p>, ...
brief <brief> names milestone <id>, which has no page
milestone <id> is neither on the roadmap nor finished
milestone <id> has no check recorded
piece <p> has landed for milestone <id>, which is not under Now and not finished
```

The landing refuses:

- A plan change with no fresh answer to a turn naming it: `<kind> change at <where> has no <trailer> trailer that covers it`.
- A filled `accepted` or `dropped` blanked, or its page deleted or renamed: that line too.
- A `Settles:` line changed while its turn is open: `<brief>: turn T<n> is changed or removed (only its Answer may change)`.
- A landing that both moves the records and finishes a milestone: `<id> is finished in the landing that moves the records: finish it and move the records in two landings`.
