# The tea stand: a demo in one command

A made-up tea stand's website. Sam is its principal: the one person who decides. Its work is split into one stream, `prices` (an area of work), and that into one piece, `price-list` (one change, on its own branch). One command walks it through the method with the real core scripts, so you can see the gate work before you set up a project of your own. Every name, answer and date in it is made up. The words are explained in [the concepts page](../../docs/guide/concepts.md).

## Run it

From a full clone of this repository (not a shallow one):

```bash
scripts/demo
```

You need macOS, Apple's command-line developer tools (they provide `/usr/bin/git`, 2.45 or later) and Node 26. You do not need `npm ci`, an account or a network.

It takes a minute or two: 105 seconds on the run below, on a busy Mac. Most of the time is the landings themselves.

## What it shows

1. **A landing refused.** The owner's branch is ready, but the design was never agreed, so `scripts/land piece price-list` refuses, and says why in one line.
2. **Sam's answer, recorded as a dated, numbered turn.** The question to Sam is turn T1 in the piece's brief. The answer goes in its `Answer:` line, with the date, and lands with a `Principal-words:` trailer naming `price-list#T1`.
3. **The landing goes through.** `scripts/land design price-list`, then `scripts/land piece price-list`.
4. **The dated trailer in `git log`.** `main` holds one commit per landing, and each of Sam's answers is a dated trailer on the landing that recorded it.

Before step 1, the setup does what [the set-up guide](../../docs/guide/set-up.md) and [the worked first piece](../../docs/guide/first-piece.md) describe: install the core, agree the stream's scope, open the piece, and write its design on the piece's branch. A few lines you will see on the way are expected:

- `init` prints a block "For the principal, by hand", asking for the template's entries in `.claude/settings.json`. The demo has already copied them in, from the core's own template.
- Every landing ends with `Next: each owner brings main into its branch at its next task boundary.` That is the core's reminder to the other sessions; in this demo there are none.
- `No project check is set: nothing of the code was checked.` The tea stand has no `check:` script set, so the landing ran no tests of its own.
- In step 3, `git merge main` reports a `CONFLICT` in `docs/product/streams/prices.md`. That is expected: landing the design stamped the piece's row on `main`, so the branch keeps `main`'s copy (`git checkout --theirs`).
- `Rulings: price-list` is the empty commit that closes a piece's branch; its message would list any rulings made during the build. The branch is closed again after the merge, so it appears twice.

Every line after a `$ ` line is that command's own output, exactly as it printed it. The demo's own lines are the `== … ==` headings, the `$ ` lines, the notice at the top, the reminder at the end, and any line starting `demo:`.

The project's files are in [`files/`](files/): the scope brief, the feature and its row, the piece's brief, Sam's turn, the design, the page and its test.

## What it writes

One new folder under your temporary folder, `tea-stand-demo-` and six random characters. It holds:
- a clone of your checkout;
- a throwaway home, where the core is installed;
- the tea stand's repository.

It reads nothing from your own home: not your git settings, not your hooks, not `~/.wideawake`. It writes nothing outside that folder.

The folder is kept so you can look around. The last line tells you how to remove it. Run the demo again and you get a new folder.

## In a clone without the release's tag

The demo installs the tagged release. If your clone was made without tags, it makes a stand-in tag `v0.1.0`, in its own clone only, never in this repository, at the commit whose core matches the change log's `0.1.0` hash. It says so before anything else, and again at the end. `git fetch --tags` in your clone brings the real tag; then there is no stand-in.

If your clone holds no commit with the `0.1.0` core, as a shallow clone may not, it stops at once with one line saying so.

## A real run

This is the output of one run from `main`, made on 22 December 2026 in a copy of this repository tagged ahead of the release. Run from another branch, the demo may first make `main` in its clone, with one more `git` line. Two long parts are cut, each marked `[...]`, and these are replaced by placeholders; nothing else is changed:
- the demo's folder is shown as `<folder>`;
- the clone it was run from is shown as `<your clone>`;
- the Node it recorded is shown as `<your node>`;
- the core's hash is shown as `sha256:<64 hex characters>`.

```
Working in <folder>

== Setting up (all inside <folder>) ==
$ git clone -q --no-local <your clone> <folder>/wideawake
$ node <folder>/wideawake/core/scripts/fetch.mjs 0.1.0
fetched Wideawake 0.1.0 into <folder>/home/.wideawake/versions/0.1.0
hash sha256:<64 hex characters>
node <your node> recorded
$ git init -q -b main
$ cp <folder>/home/.wideawake/versions/0.1.0/core/templates/claude/settings-deny.json <folder>/tea-stand/.claude/settings.json
$ git add .claude/settings.json
$ git commit -q -m "Deny push and deploy to sessions"
$ git switch -q -c piece/wideawake-install
$ node <folder>/home/.wideawake/versions/0.1.0/core/scripts/init.mjs --project tea-stand --principal Sam --stream prices --stream-summary "The stand's price list" --what-it-is "A tea stand's website"
wrote wideawake.yaml
wrote scripts/land
wrote scripts/check
wrote scripts/status
wrote docs/product/product.md
wrote docs/product/streams/prices.md
wrote docs/product/briefs/.gitkeep
wrote CLAUDE.md
committed 3bf3361 on piece/wideawake-install
For the principal, by hand: Wideawake writes no settings file.
In .claude/settings.json, add these entries to the list at "permissions" > "deny" (make the file and the list if they are missing):
  "Bash(git push *)",
  [... the other entries of core/templates/claude/settings-deny.json]
Check, from the repository's top folder (it prints one sentence and nothing from the file):
  grep -sqF '"Bash(git push *)"' .claude/settings.json && [... the same for each entry] && echo "The push and deploy denials are in place." || echo "Some push or deploy denials are missing."
Way back: remove those entries from "permissions" > "deny".
Next, with the principal:
1. Read them the whole of wideawake.yaml.
2. Write the install message in a file outside this repository (under $TMPDIR, say): a first line "Install Wideawake", a blank line, the whole of wideawake.yaml, a blank line, then this one line, starting at the left edge, with their words and the date they said them:
Principal-words: "<their words>" (<YYYY-MM-DD>)
3. Switch to main and run:
node <folder>/home/.wideawake/versions/0.1.0/core/scripts/land.mjs install --from <your Wideawake clone> -F <that file>
If the denials are not yet committed on main, make or change no .claude/settings.json until the landing has gone through: a new or changed file stops land install, so move it aside if you already have.
Then do the settings step and commit that one file on main yourself; land install cannot take it:
git add .claude/settings.json && git commit -m "Deny push and deploy to sessions"
$ git show piece/wideawake-install:wideawake.yaml
wideawake: 0.1.0
core_hash: sha256:<64 hex characters>
core_from: user
project: tea-stand
principal:
  name: Sam
$ # write install-message.txt
$ git switch -q main
$ node <folder>/home/.wideawake/versions/0.1.0/core/scripts/land.mjs install --from <folder>/wideawake -F <folder>/tmp/install-message.txt
landed install
land install ran no project check: it lands only the method's own files.
Next: each owner brings main into its branch at its next task boundary.
$ # write docs/product/briefs/scope-prices.md
$ # write docs/product/streams/prices.md (state, scope_agreed)
$ # write scope-message.txt
$ scripts/land pages -F <folder>/tmp/scope-message.txt
landed pages
Next: each owner brings main into its branch at its next task boundary.
$ # add to docs/product/streams/prices.md
$ # write docs/product/briefs/price-list.md
$ scripts/land pages -m "Open the price-list piece"
landed pages
Next: each owner brings main into its branch at its next task boundary.
$ git switch -q -c piece/price-list
$ # write docs/superpowers/specs/2026-12-22-price-list-design.md
$ # write docs/product/streams/prices.md (the design doc cell)
$ git add docs/superpowers/specs/2026-12-22-price-list-design.md docs/product/streams/prices.md
$ git commit -q -m "Price list: the design"
$ # write test/prices.test.mjs
$ git add test/prices.test.mjs
$ git commit -q -m "Price list: the failing test"
$ # write site/prices.json
$ # write site/prices.html
$ git add site/prices.json site/prices.html
$ git commit -q -m "Price list: the page"
$ git commit -q --allow-empty -m "Rulings: price-list"
$ git switch -q main

== 1. A landing refused: the design was never agreed ==
$ scripts/land piece price-list -m "Land the price list"
land: refused: land piece price-list: the row is "next", not agreed

== 2. Sam's answer, recorded as a dated, numbered turn ==
$ # add to docs/product/briefs/price-list.md
$ tail -n 9 <folder>/tea-stand/docs/product/briefs/price-list.md
### T1: Is the price-list design agreed?
- Needs: Sam
- Options: agree it as written; change it first
- Proposed: agree it as written
- Basis: sourced: docs/superpowers/specs/2026-12-22-price-list-design.md on piece/price-list
- If otherwise: the owner rewrites the design
- Meanwhile: the piece waits
- Asked: 2026-12-22
- Answer: Sam, "Agreed: one page, prices in pence.", 2026-12-22
$ # write answer-message.txt
$ scripts/land pages -F <folder>/tmp/answer-message.txt
landed pages
Next: each owner brings main into its branch at its next task boundary.

== 3. The landing goes through ==
$ scripts/land design price-list
landed design price-list
Next: each owner brings main into its branch at its next task boundary.
$ git switch -q piece/price-list
$ git merge main
Auto-merging docs/product/streams/prices.md
CONFLICT (content): Merge conflict in docs/product/streams/prices.md
Automatic merge failed; fix conflicts and then commit the result.
$ git checkout --theirs docs/product/streams/prices.md
Updated 1 path from the index
$ git add docs/product/streams/prices.md
$ git commit -q --no-edit
$ git commit -q --allow-empty -m "Rulings: price-list"
$ git switch -q main
$ scripts/land piece price-list -m "Land the price list"
landed piece price-list
No project check is set: nothing of the code was checked.
Next: each owner brings main into its branch at its next task boundary.

== 4. The dated trailer in git log ==
$ git log --first-parent --format='%h %ad %s%n%(trailers)' --date=short main
e7ec2dc 2026-12-22 Land the price list

7b01484 2026-12-22 Land design price-list

0bef9ff 2026-12-22 Record Sam's answer on the price-list design
Principal-words: price-list#T1: "Agreed: one page, prices in pence." (2026-12-22)

dfe2e3a 2026-12-22 Open the price-list piece

3686093 2026-12-22 Agree the scope of prices
Principal-words: scope-prices#T1: "The price list and nothing else." (2026-12-22)

b1634f8 2026-12-22 Install Wideawake 0.1.0
Principal-words: "Install it as read." (2026-12-22)

28aeb22 2026-12-22 Deny push and deploy to sessions


== Done ==
Everything above ran in <folder>. Look around, then remove it: rm -rf <folder>
```
