# Changelog

**Not yet released.**
`wideawake keeper`, run in a dashboard's folder, builds its list when `main` moves and every hour; it does not send it.
`wideawake build` refuses a list with more than 1,000 entries in one place, such as `decided`, and names each one with its length. The script that sends from the Mac takes no more, so such a list never reached the phone.
An answer made from a list that was too old is now told as late on the phone, where nobody was told before. The phone says so once `main` has a commit after that list's. It does not ask for a new answer where another one stands or passes, or where the question no longer waits.
`land upgrade` now carries `scripts/land`, `scripts/check` and `scripts/status` with the version lines and the rule block, in one commit.
Before `main` moves it tries the result in a temporary repository, which takes about half a minute; the repository's own hooks and git settings, and the project's own check under the new version, are not tried.
`plan-upgrade` prints the question for a move to another version, or for the settle, with the change log entries, the landing's message and the command. It tries the move first and changes nothing in the project.
The question for an upgrade has a fixed text now, and `land upgrade` takes no other. Only `yes` moves the project, and that answer is good for that move and for no other landing. A question of the project's own must not begin like one of them, for example "Run Wideawake 0.2.0 …".
`check` says in one line when `scripts/land`, `scripts/check` or `scripts/status` on `main` is not the pinned version's, with the command that asks for it. It stays green.
`land` says why it cannot read a clone's change log: the clone is behind, or it has no `main`.
`land upgrade` to the version a project already names settles it: it carries whatever of the rule block and the scripts is not that version's.
A project's check must not run `scripts/status --check`, and must not be one of the three scripts.
On 0.1.0, the move itself runs 0.1.0's `land upgrade`, which runs no trial and carries no script. The new scripts differ, so a second landing, the settle, brings them.
`land` refuses in a shallow clone, since it cannot see the whole history; for a clone made with `--depth`, `git fetch --unshallow` cures that. `check` still works in one, and says so when it cannot judge the merge with `main`.
A grafts file or a commit-graph in the repository no longer changes what `land` and `check` read.
`pull.twohead` and `merge.default` in the repository's git settings no longer change how `land` merges. With `pull.twohead=ours`, 0.1.0 says that a piece has landed and leaves its changes out; with `merge.default=union`, it lands a conflict with both sides' lines.
A merge driver or a hook in the repository's git settings no longer runs during a landing when its name is empty or holds U+2028 or U+2029, and neither does a filter at the merge and the commit. One whose name is not UTF-8 makes `land` refuse in one line. The check whether `main` is clean runs no hook any more.
`land`, `check`, `status`, `init` and the three scripts read the branch `main` by its exact name too, and take neither a tag nor a second branch for it.
`land` takes every branch that it lands in the same way: a piece, an area of work, an outside change and the install. A tag in the place of a deleted branch no longer lands. A branch that only points at another one, a second branch in other letters and a broken ref file are refused in a line that names them.
An invisible character (U+FEFF) at the start of a record's text is dropped, so it no longer makes the answer to a question be refused.
The preview of a project folder reads the branch `main` by its exact name. With no such branch, a tag called `refs/heads/main` is no longer taken for it. A second branch `Main`, and a `main` that only points at another branch or tag, are refused in one line.
The guard takes `main` the same way before it pushes or restores. It pushes `main` only when it is the last landing in its signed list, and puts its own copy right by itself.
A branch that is `main` in other letters, such as `Main`, puts the guard in alarm. `restore` keeps its commit on a stray branch and moves the name aside.
`restore` says that it is done only when every file of the signed commit stands in the checkout as it was signed. One that does not is moved aside, and the signed one is written in its place.
A file stays where it is when it is over 128 MB, when a folder on its path is a link, or when the folder for moved files already has something of that name. `restore` then does not say that it is done, and gives a reason.
A file that is in no commit is not looked at. `restore` does not run filters such as Git LFS: with a file that needs one, it names the file and does not say that it is done.
The same holds for a changed file whose attributes ask for `ident` or for another encoding: `restore` names it and leaves it where it is.
An installed guard has this once you install it again.
When `guard-install` stops, its undo list can be pasted later without harm to what came after it: a command that takes something away or puts something back, apart from two temporary files of a recovery, looks first whether it still finds what the stopped run left, and otherwise does nothing. Before, a list pasted after a later good install removed the working guard with its only key, and one pasted after a later recovery overwrote the new key.
The `system` form has one fixed installer, `core/install/wideawake-installer`, that you put in place once at the admin login. Root owns it, it takes each version as data, and it runs nothing of a version as root. No version's own installer runs any more; the copy inside a version is only data.
`sudo /usr/local/lib/wideawake/installer install <version> --node <path>` installs a version and `remove <version>` takes it away. It refuses a sessions' account that can act as root. The two blocks to paste are in the guide's system install page (`docs/guide/system-install.md`); it has not yet run on a real Mac.
`sudo /usr/local/lib/wideawake/installer check <project folder>` says whether the project in that folder uses the installed version at this moment, `main` and its three scripts included; it changes nothing.
When a version of the `system` form is missing, a project's script now sends you to the system install guide and names no command. In a project still on 0.1.0's scripts, the line names 0.1.0's installer and a hash: use neither.
The courier of 0.1.0 looked for the wake job in the wrong folder, so the page could say that the lead is not told of new items although it was. An installed courier has the cure once you install it again.
A list that the courier could not check in time, because the Mac was too busy, was given up after three runs and stayed unsent until the next build. Now the courier tries it again after pauses of 2 to at most 30 minutes, and says `display=late:` in its log meanwhile. A list the old courier gave up on for that reason goes out at the first run after you install it again.
The courier refused a whole list as soon as one question had `offersNone` or `replaces`, or the list had `heavy` or `reworked`. It now takes all of format 2. Run `wideawake build` once after you install the courier again, so that a list the old one had refused is looked at again.
One failed start of the Mac's own `plutil` is no longer remembered as a refusal of the list: the courier looks a second time first.
An empty `display.json`, or an empty file in the courier's outbox, ended every run of the courier until the file was replaced: nothing was sent and no answer came. Now the file is refused and the run goes on. An installed courier has the cure once you install it again.
A project's flag that changed between two runs of the courier no longer gets lost, so the lead is told of what arrived then.
An install of the courier and the wake that stops half way no longer leaves the Mac without them. While the files change, Ctrl-C and a closed window do nothing; a step that fails puts the old files back; after a power cut, the next run of the installer does.
The installer now takes the place of a courier that was installed under another name: it stops the older jobs before it loads the new ones, and keeps the older files. Before, both would have run.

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
