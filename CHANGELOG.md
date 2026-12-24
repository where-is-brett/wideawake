# Changelog

**Not yet released.**
`wideawake keeper`, run in a dashboard's folder, builds its list when `main` moves and every hour; it does not send it.
`land upgrade` now carries `scripts/land`, `scripts/check` and `scripts/status` with the version lines and the rule block, in one commit.
Before `main` moves it tries the result in a temporary repository, which takes about half a minute; the repository's own hooks and git settings, and the project's own check under the new version, are not tried.
`land upgrade` to the version a project already names settles it: it carries whatever of the rule block and the scripts is not that version's.
A project's check must not run `scripts/status --check`, and must not be one of the three scripts.
On 0.1.0, the move itself runs 0.1.0's `land upgrade`, which runs no trial and carries no script. The new scripts differ, so a second landing, the settle, brings them.
`land` refuses in a shallow clone, since it cannot see the whole history; for a clone made with `--depth`, `git fetch --unshallow` cures that. `check` still works in one, and says so when it cannot judge the merge with `main`.
A grafts file or a commit-graph in the repository no longer changes what `land` and `check` read.
`pull.twohead` and `merge.default` in the repository's git settings no longer change how `land` merges. With `pull.twohead=ours`, 0.1.0 says that a piece has landed and leaves its changes out; with `merge.default=union`, it lands a conflict with both sides' lines.
A merge driver in the repository's git settings no longer runs during a landing when its name is empty or holds U+2028 or U+2029. One whose name is not UTF-8 makes `land` refuse in one line.
`land`, `check`, `status`, `init` and the three scripts read the branch `main` by its exact name too, and take neither a tag nor a second branch for it.
An invisible character (U+FEFF) at the start of a record's text is dropped, so it no longer makes the answer to a question be refused.
The preview of a project folder reads the branch `main` by its exact name. With no such branch, a tag called `refs/heads/main` is no longer taken for it. A second branch `Main`, and a `main` that only points at another branch or tag, are refused in one line.
The guard takes `main` the same way before it pushes or restores. It pushes `main` only when it is the last landing in its signed list, and puts its own copy right by itself.
A branch that is `main` in other letters, such as `Main`, puts the guard in alarm. `restore` keeps its commit on a stray branch and moves the name aside.
`restore` says that it is done only when every file of the signed commit stands in the checkout as it was signed. One that does not is moved aside, and the signed one is written in its place.
A file stays where it is when it is over 128 MB, when a folder on its path is a link, or when the folder for moved files already has something of that name. `restore` then does not say that it is done, and gives a reason.
A file that is in no commit is not looked at. `restore` does not run filters such as Git LFS: with a file that needs one, it names the file and does not say that it is done.
An installed guard has this once you install it again.
The `system` form has one fixed installer, `core/install/wideawake-installer`, that you put in place once at the admin login. Root owns it, it takes each version as data, and it runs nothing of a version as root. No version's own installer runs any more; the copy inside a version is only data.
`sudo /usr/local/lib/wideawake/installer install <version> --node <path>` installs a version and `remove <version>` takes it away. It refuses a sessions' account that can act as root. The two blocks to paste are in the guide's system install page (`docs/guide/system-install.md`); it has not yet run on a real Mac.
`sudo /usr/local/lib/wideawake/installer check <project folder>` says whether the project in that folder uses the installed version at this moment, `main` and its three scripts included; it changes nothing.
The line a project's script prints when a version is missing still names 0.1.0's installer: use neither that command nor its hash.
The courier of 0.1.0 looked for the wake job in the wrong folder, so the page could say that the lead is not told of new items although it was. An installed courier has the cure once you install it again.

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
