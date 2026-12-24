# Roadmap

What comes next, in rough order. Nothing here has a date. Each item is planned, not promised; the order can change.

## Next

- **A page that lists every refusal**, made from the code, and a worked example of a protected change. [The records page](docs/guide/records.md) already gives each record's exact format, templates to copy, and the refusals met most.
- **Landings recorded by the guard**: `scripts/land` sends each landing to the guard, so a `main` that moved without one shows.
- **Each outside commit's sign-off checked** by a script, not by eye.
- **A badge and the test count in the README**, from the public CI, which is set up to run the full check on macOS for every pull request.

## Later

- **Linux.** The hand-over scripts call macOS programs today.
- **A way onto the `system` form of the core**, where sessions cannot change the code that checks them. [Its installer is built](docs/design/versions.md#the-system-form), owned by root and put in place once, and has not yet run on a real Mac; no landing moves a project onto the form yet.
- **One command for the method itself** (`init`, `fetch`, `land`), packaged. The dashboard's package already has a command `wideawake`, from 0.2.0 (not released yet).
- **More of the dashboard for your own projects**: many projects on one site, and steps to answer from your phone. [The guide](docs/guide/dashboard.md) puts a read-only page online from 0.2.0 (not released yet), and `scripts/preview` shows one project on your own computer.
- **Signed release tags.**
- **Ending a key ends stay-on sessions too.** Before answers given with the check off are counted (`CHECK_OFF_COUNTS` in `format/contract.js`), an ended answer key must stop sessions switched to stay on on the Mac's side as well, whatever start day they carry.
- **Quicker replies in the dashboard's chat**: an idea for a short-lived helper that answers a chat message while the project's lead is busy, without deciding anything itself.

To suggest something, open an issue. See [CONTRIBUTING.md](CONTRIBUTING.md).
