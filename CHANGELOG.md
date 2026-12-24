# Changelog

## 0.2.0 (2026-12-24)
Hash: sha256:2b4290572b9d56621f8dc239fb132d2f28be25beb582091546fe0ce7f55a512e
Safe mid-piece: no
Approved: <open: the yes and its date>

Landings are safer, and from this version on a move to the next one is tried before it counts. The dashboard comes as a package.

**What is safer**
- With `pull.twohead=ours` or `merge.default=union` in the git settings of your project's repository, `land` could say "landed" and leave a branch's changes out, or keep both sides of a conflict. These settings no longer have a say.
- In a clone made with `--depth`, `land` could take a branch that it must refuse, since it could not see the whole history. It refuses there now; `git fetch --unshallow` cures that. Files in git's folder that bend the history no longer change what `land` and `check` read.
- With a second branch `Main` beside `main`, `check` could miss a changed protected file. With a tag called `main`, `land` refused every landing, and `check` did not compare the status files. Both read `main` by its exact name now, and refuse a second one.
- Once you are on 0.2.0, `land upgrade` tries the next version in a temporary repository before `main` moves. That takes about half a minute. It does not try your repository's own hooks and git settings, or your own check under the new version.
- Your `yes` to a move is then good for that move alone.

**If your project is on 0.1.0**
Your project stays as it is until you move. `docs/guide/upgrade.md` has each step; most of them are your lead's.
1. If you already run a dashboard, deploy its site and install its courier again first, yourself. The courier is the job that sends the list from your Mac. The old one may never show you the question, and nothing tells you so.
2. If your project's own check is `scripts/land`, `scripts/check` or `scripts/status`, have your lead move it to another file first and name that file at `check:` in `wideawake.yaml`, in a landing of its own that needs your yes. These three are Wideawake's, and the move writes them.
3. Do it between pieces: the move waits while a piece is under way.
4. You are asked twice: once for the move, and once for the three scripts, which 0.1.0 cannot bring along. Each time, open `CHANGELOG.md` yourself on Wideawake's page on GitHub, at the tag `v0.2.0`, not in your clone, which sessions can write. Compare the `Hash:` line under 0.2.0 with the hash in the question's `Basis:` line. If one character differs, tell your lead to stop. If they are the same, type `yes` to your lead; there is nothing to tap on a dashboard.
5. If `scripts/land` no longer starts after the move, undo that one commit on `main` yourself: see "Recovery" in the guide. `plan-upgrade` tries the move before you are asked, but the landing itself does not try it again.

The commands took between two and a half and four and a half minutes in three timed walks, on a small made-up project with no check of its own. Your reading and your own check come on top.
You can go back to 0.1.0 with one yes. Moving up again then takes two, as the first time.
Before any later move, your own check must not run `scripts/status --check`.

**Apart from the move**
These are not part of the version that your project names. Each one you use has its cures only when you renew it.
- The managed settings for the Mac let some forced pushes through without asking you. With the new entries they ask, and `git -c`, which changes git's settings for one command, is refused, so sessions can no longer use it. Make the change by hand, as `machine/run-list.md` says, and do not copy over your file: two old entries have to go, and the rules page gets a line.
- The courier could hold back a good list: until the next build when the Mac was too busy, and for as long as a question offered "None of these" or held certain hashes. An empty list file stopped it altogether. It could also say that the lead is not told of new items although it was. Once it is installed again, run `wideawake build` once.
- The page now shows every option that differs from the proposal in more than capital letters, spaces or a mark at the end. Before, one that differed only in a sign, such as "Pay €100" beside "Pay $100", was left out without a word.
- One pattern in a script kept Safari before 16.4 from loading the page. It is gone. The page has not been tried in such a Safari, and before 15.4 other things that it needs are missing.
- The page, for those who already answer on it: Undo stays in reach until the answer is sent, and an answer that came too late is told on the phone.
- The guard, an optional second record of landings, has several cures. `land` does not call it yet.

**What is new**
- The dashboard is a package, `wideawake`, with a command of the same name. `docs/guide/dashboard.md` is the way to a page online that you can read and not answer on. It needs a Cloudflare account and a domain of your own, which costs money. Its online steps have not been walked yet. Install the package only from this release's file: on npm there is just a placeholder.
- A project that keeps its records the way Wideawake does needs only a very short adapter: step 8 of `docs/guide/answering.md` has it. `wideawake keeper` builds the page's list by itself; it does not send it.
- `check` says when the three scripts on `main` are not those of your version, and names the command that asks for them.
- The `system` form keeps Wideawake's code where only an administrator can change it. It is for developers only. It has one installer now, which you put in place once; in 0.1.0 each version brought its own and ran it with full rights over your Mac. If an old script prints an install command, use neither that command nor its hash.

**What is still open**
- A known fault, in 0.1.0 too: if a session commits to `main` in some other way while `scripts/land` runs, and that landing is refused, the commit is taken off `main` and no line says so. Until this is mended, change `main` only through `scripts/land`. If it has happened, `git reflog main` still lists the commit, and `git show --name-only <commit>` its files. Leave out those among your records (`docs/product/`, unless you chose another place): they can be the landing's own, and with them the refused piece counts as landed. Take back only what the session itself changed, with `git restore --source=<commit> -- <file>`, and read each file before you commit it: it can hold lines of the refused piece.
- Steps 5 to 11 of the dashboard's guide, which put the page online, have not been walked.
- Answering from the phone is written, but nobody has walked it on a real Mac, and it is not offered. Its module `wideawake/answers` may still change. The live chat cannot be used yet.
- Nobody has installed the `system` form by hand on a real Mac. <open: after the last rehearsal> The tests of its installer that need an administrator's rights ran on a Mac that GitHub lends: ten of eleven passed, and the eleventh failed through a fault in the test itself. The mended test, and a later change to the installer's `check`, have not run there yet. No landing moves a project onto it yet.
- Nobody outside Wideawake's first project has used it.

## 0.1.0 (2026-12-22)
Hash: sha256:b2808f828fe9429eb4354e635a05350418660ecd300e9612fa1ab77de3485c6a
Safe mid-piece: no
Approved: the maintainer, 2026-12-22

The first public release, for a project's lead and owners.
It has the project file, `init`, `fetch` and the hand-over, `land` with its seven forms, `check` and `status`.
It has the `piece` and `scope` work items, the protected set, and the rule pages, planning pages included.
Four extras are each on only when `extras:` in the project file switches them on; the guide's status page (`docs/guide/status.md`) names them. Two more, `signed_answers` and `guard`, are not in this version; a project file that names either stops with `extra "<name>" is not in this version`.
It works on SHA-1 and SHA-256 repositories.
Questions and answers are dated in the project's `time_zone`; while none is named, any date that is today somewhere on Earth counts as the landing day.
The `system` form has its installer, but no landing moves a project onto it yet.
There is no upgrade path from pre-release installs: install fresh.
A version is the files under `core/` and `VERSION`.
