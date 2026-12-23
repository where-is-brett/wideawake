# Changelog

**Not yet released.**
`wideawake keeper`, run in a dashboard's folder, builds its list when `main` moves and every hour; it does not send it.
`land upgrade` now carries `scripts/land`, `scripts/check` and `scripts/status` with the version lines and the rule block, in one commit.
Before `main` moves it tries the result in a temporary repository, which takes about half a minute; the repository's own hooks and git settings, and the project's own check under the new version, are not tried.
`land upgrade` to the version a project already names settles it: it carries whatever of the rule block and the scripts is not that version's.
A project's check must not run `scripts/status --check`, and must not be one of the three scripts.
On 0.1.0, the move itself runs 0.1.0's `land upgrade`, which runs no trial and carries no script: if the new scripts differ, settle afterwards.
The preview of a project folder reads the branch `main` by its exact name. With no such branch, a tag called `refs/heads/main` is no longer taken for it. A second branch `Main`, and a `main` that only points at another branch or tag, are refused in one line.
The guard takes `main` the same way before it pushes or restores. It pushes `main` only when it is the last landing in its signed list, and puts its own copy right by itself.
A branch that is `main` in other letters, such as `Main`, puts the guard in alarm. `restore` keeps its commit on a stray branch and moves the name aside.
`restore` says that it is done only when every file of the signed commit stands in the checkout as it was signed. One that does not is moved aside, and the signed one is written in its place. A file that is in no commit is not looked at. It does not run filters such as Git LFS: with a file that needs one, it names the file and does not say so.
An installed guard has this once you install it again.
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
