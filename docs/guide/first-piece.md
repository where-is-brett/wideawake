# A worked first piece

For Wideawake 0.1.0, as of 21 December 2026, with the planning records. A made-up project: a tea stand's website. Its principal is Sam. Its one stream, `prices`, gets one piece, `price-list`: a page that lists each drink and its price.

Every file and command from section 1 on was run, in this order, in one checkout, on 22 December 2026, in a scratch folder, after steps 1 to 7 of [the set-up guide](set-up.md). Each landing printed what is shown. The dates and the commit id shown are examples from 17 December; yours will differ.

In real use, sessions write these files and you only type your answers to the lead. Here every step is spelled out so you can see what the method checks. The exact format of each record, and a template for it, is on [the records page](records.md).

## Before the first piece: the plan

In real use the lead's planning conversation comes first, as [the concepts page](concepts.md#the-plan-destination-roadmap-milestones) describes. This section is described here and was not run: the walk-through starts at section 1, without a plan.

For this one-stream stand the plan is small. The lead would ask for it in one turn of a `plan` brief:

```markdown
### T1: Is this the plan?
- Needs: Sam
- Options: yes; change it
- Proposed: yes
- Basis: guess
- If otherwise: change the plan
- Meanwhile: nothing is built
- Asked: 2026-12-17
- Settles: destination, roadmap, scope prices
- Answer:
```

Your one answer would also fill `scope_agreed`, so section 1's separate scope brief would not be needed.

Had this plan been landed, the piece's brief would also carry `milestone: <id>`.

## 1. Agree the stream's scope

The lead writes a scope brief, `docs/product/briefs/scope-prices.md`, with one turn for you:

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
- Options: the price list only; prices and orders
- Proposed: the price list only
- Basis: guess
- If otherwise: widen the stream later
- Meanwhile: nothing starts
- Asked: 2026-12-17
- Answer: Sam, "The price list and nothing else.", 2026-12-17
```

You type "The price list and nothing else." to the lead. The lead records it in the `Answer:` line, and changes the front matter of `docs/product/streams/prices.md`:

```
state: active
scope_agreed: Sam, "The price list and nothing else.", 2026-12-17
```

It leaves both edits uncommitted, on `main`: `land pages` lands what the checkout holds, and committing them by hand would move `main` outside a landing. The trailer names the brief and the turn your words answer:

```bash
printf 'Agree the scope of prices\n\nPrincipal-words: scope-prices#T1: "The price list and nothing else." (2026-12-17)\n' > "$TMPDIR/scope-message.txt"
```

```bash
scripts/land pages -F "$TMPDIR/scope-message.txt"
```

```
landed pages
Next: each owner brings main into its branch at its next task boundary.
```

Without the `scope-prices#T1:` part, it refuses: `land: refused: answer change at scope-prices#T1 has no Principal-words trailer that covers it (and 1 more)`.

## 2. Open the piece: a feature, a row and a brief

The lead adds a feature to the end of the PRD, `docs/product/streams/prices.md`, with the piece's row:

```markdown
### Price list
Why: Customers want to see what a cup costs before they queue.
State: Not started, 2026-12-17
Live:

| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |
|---|---|---|---|---|---|---|---|
| price-list | next | lead | | | | | |
```

`Decides: lead` means the lead may agree the design for you. Put your own name there to keep that decision; the design then lands only once a turn in the piece's brief carries your answer.

And the piece's brief, `docs/product/briefs/price-list.md`, with no turns yet:

```markdown
---
brief: price-list
kind: piece
stream: prices
feature: price-list
piece: price-list
state: open
updated: 2026-12-17
---
# Price list

## Where this sits
Prices, the first piece.

## What it is for
A page that lists each drink and its price.

## Turns
```

The row and the brief land together, uncommitted on `main` as before; a brief whose piece has no row is refused. The row's design doc stays empty until the doc exists.

```bash
scripts/land pages -m "Open the price-list piece"
```

```
landed pages
Next: each owner brings main into its branch at its next task boundary.
```

## 3. The design, on the piece's branch

The owner of `prices` makes the branch and writes the design doc. Design docs live under `docs/superpowers/specs/` unless `wideawake.yaml` says otherwise (`records.specs`).

This walk-through uses one checkout and `git switch` for brevity. In real use an owner works in its own worktree; a branch held by a worktree cannot be switched to in another checkout.

```bash
git switch -c piece/price-list
```

```bash
mkdir -p docs/superpowers/specs
```

`docs/superpowers/specs/2026-12-17-price-list-design.md`:

```markdown
# Price list: design

A static page, `site/prices.html`, lists each drink and its price.
Prices live in `site/prices.json`, in whole pence. A test checks every price is a whole number above zero.
```

It names the doc in the row, still `next`:

```
| price-list | next | lead | | | `docs/superpowers/specs/2026-12-17-price-list-design.md` | | |
```

```bash
git add docs/superpowers/specs/2026-12-17-price-list-design.md docs/product/streams/prices.md
```

```bash
git commit -m "Price list: the design"
```

## 4. The lead agrees the design by landing it

```bash
git switch main
```

```bash
scripts/land design price-list
```

```
landed design price-list
Next: each owner brings main into its branch at its next task boundary.
```

The row on `main` now reads `agreed`, with who agreed it, the day and the design commit:

```
| price-list | agreed | lead | | lead, 2026-12-17, b86fcbd | `docs/superpowers/specs/2026-12-17-price-list-design.md` | | |
```

## 5. Plan and build, test first

The owner brings `main` into the branch. When the branch held only its PRD and design doc, as here, `land design` merged it, so this merge is clean; until the branch's next commit its tip is on `main`, so `status --live` does not list the piece. When the branch held anything else, `land design` copied the row and the doc instead, and the PRD row conflicts, because `main` stamped it; then keep `main`'s copy with the third command:

```bash
git switch piece/price-list
```

```bash
git merge main
```

```bash
git checkout --theirs docs/product/streams/prices.md && git add docs/product/streams/prices.md && git commit --no-edit
```

```bash
mkdir -p docs/superpowers/plans site test
```

The plan, `docs/superpowers/plans/2026-12-17-price-list.md`:

```markdown
# Price list: plan

1. Write test/prices.test.mjs: every price is a whole number above zero. Run it; it fails.
2. Write site/prices.json and site/prices.html. Run the test; it passes.
```

```bash
git add docs/superpowers/plans/2026-12-17-price-list.md && git commit -m "Price list: the plan"
```

The lead confirms the plan. This example leaves the row's `Plan` cell empty; when it is filled on `main`, an upgrade to a new minor version waits for the piece to land.

Builders write the test first, `test/prices.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('every price is a whole number of pence above zero', () => {
  const prices = JSON.parse(fs.readFileSync(new URL('../site/prices.json', import.meta.url), 'utf8'));
  for (const [drink, pence] of Object.entries(prices)) assert.ok(Number.isInteger(pence) && pence > 0, drink);
});
```

```bash
git add test/prices.test.mjs && git commit -m "Price list: the failing test"
```

Then the page. `site/prices.json`:

```json
{ "Green tea": 180, "Black tea": 160, "Mint tea": 200 }
```

`site/prices.html`:

```html
<!doctype html>
<title>Prices</title>
<ul><li>Green tea 1.80</li><li>Black tea 1.60</li><li>Mint tea 2.00</li></ul>
```

```bash
node --test test/
```

It ends with `pass 1` and `fail 0`.

```bash
git add site/prices.json site/prices.html && git commit -m "Price list: the page"
```

A review reads the branch against the design doc before landing.

## 6. Close the branch with its rulings

The branch's last commit is empty. Its subject is `Rulings: <piece>`; its body, if any, lists the rulings made during the build and any small things left for later. It holds no trailer.

```bash
git commit --allow-empty -m "Rulings: price-list"
```

## 7. The lead lands the piece

```bash
git switch main
```

```bash
scripts/land piece price-list -m "Land the price list"
```

```
landed piece price-list
No project check is set: nothing of the code was checked.
Next: each owner brings main into its branch at its next task boundary.
```

The row now reads `landed`, and the brief's `state:` reads `closed`. `scripts/status` writes `docs/product/status.md` and `status.json`; the page is the lead's one read on waking.

To have each landing run your tests, set `check:` in `wideawake.yaml` to a script in your project. `wideawake.yaml` is protected, and changing it also rewrites the rule block in `CLAUDE.md`, so that change needs your dated answer to a turn that names both files, as [the concepts page](concepts.md#the-protected-set) describes.

## 8. Bring the stream's page up to date

The stream's page, `docs/product/streams/prices.md`, still says that its scope waits on Sam and that the price list is not started. When those dates are older than the landing, `docs/product/status.md` lists a warning, for example `stale state: prices/price-list`. Closing a piece also means filling the stream's `In force` section with what holds now, one bullet a line, each ending with its source. So the lead ends each piece by updating all three places. Under `## State`:

```
The price list has landed, 2026-12-17.
```

Under `## In force`, with the design doc's file name as the source:

```
- `site/prices.html` lists each drink and its price. Prices are in `site/prices.json`, in whole pence. (specs/2026-12-17-price-list-design.md)
```

Under `### Price list`:

```
State: Landed, 2026-12-17
```

The date in the two State lines is the day the landing stamped: the `updated:` line of the piece's brief. The three edits land together, uncommitted on `main` as before:

```bash
scripts/land pages -m "Bring the prices page up to date"
```

```
landed pages
Next: each owner brings main into its branch at its next task boundary.
```

`docs/product/status.md` now lists no warnings. `scripts/status` still prints `no roadmap yet`, because this walk-through has no plan.

## What this example leaves out

- Turns during the build. A turn added to the piece's brief stops the piece landing until you answer it.
- Protected files: [the concepts page](concepts.md#the-protected-set) says how a change to one lands. A worked example is not written yet.
- `outside` paths, upgrades, and the `prd` form.
- The plan's later steps: a milestone's page, its check, and finishing it ([the concepts page](concepts.md#the-plan-destination-roadmap-milestones)).
