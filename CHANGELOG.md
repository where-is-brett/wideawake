# Changelog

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
