# Tea stand: an example adapter

This folder is a made-up adapter for a made-up tea stand. It shows what an adapter holds and nothing more: a record in `fixtures/status.json`, a map to the neutral display, no heavy actions, and deploy files that carry only reserved values (`.example`, `.invalid`, zeros).

The record may carry an optional `plan` part; the shipped record carries a made-up one.

These parts of the record are optional too. A record without them maps as before.

| In the record | Key of the display |
|---|---|
| `areas[].place` | `groups[].place`, sent for every group or for none |
| `loose.place` | `groups[].place` of the loose group |
| `decided[].by` | `decided[].by` |
| `decided[].about` | `decided[].question` (the question it answered) |
| `decided[].why` | `decided[].why` |
| `plan.current.short` | `plan.now.short` |
| `plan.current.steps[]`: `id`, `area`, `state`, `day`, `waits` | `plan.now.pieces[]`, sent when there are 1 to 40 steps and each has an `id` |
| `plan.past` | `plan.past` |
| `plan.asks` | `plan.asks` |

A step's `done` wins over its `state`. `waits` and `asks` take question ids as the record writes them.
Places are whole numbers from 0 to 39, each used once; otherwise no place is sent.
Without `loose.place` the loose group takes the smallest free place and moves when an area comes or goes.
`decided[].by` is `principal` or `coordinator`.
Write `plan.past` newest first: only the first 20 are sent.
Lengths and counts are in [the dashboard design](../../../docs/design/dashboard.md).

It is not a real project, and a copy of this folder does not run by itself: its files name others of this repository. To start your own, follow [a dashboard of your own](../../../docs/guide/dashboard.md), which installs the package, and come back here for a longer example of a map.
