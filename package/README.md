# The `wideawake` package

A private page that shows what is waiting on you across your projects, and follows the work.
Answering there needs keys and jobs on your Mac, and is not offered yet.
This package is the dashboard, to run in a project of your own with an adapter of your own.

The first version with the package is 0.2.0. Install it only from its release file, at that file's own address, never by name. In the npm registry, `wideawake` is this project's too, but the version you would get there, 0.0.1, is a placeholder that says where to install from.

A project may import `wideawake/adapter`, `wideawake/certificate`, `wideawake/contract`, `wideawake/proof`, `wideawake/guard-client`, `wideawake/testing`, `wideawake/records` and `wideawake/answers`.
The command is `wideawake`. It works for the folder it is run in.

`wideawake/records` is the adapter of a project that keeps its records in the core's form: `import { recordsAdapter } from 'wideawake/records';`
The form is explained in `docs/guide/records.md` in the repository.

`wideawake/answers` is for a project with an answers command of its own: `import { commandFor } from 'wideawake/answers';`
Most projects need only the adapter's part `answers`, not `wideawake/answers`.
`wideawake/answers` may change with any second-number version.

These files keep their places in the package: `site/index.js`, `site/public/`, `site/schema*.sql`, `mac/install/wideawake-install`, `mac/install/first-run.txt`, `mac/keychain-prompt`, `mac/courier/courier`, `mac/courier/wake` and `package/bin.js`.
Their places are promised, not what is in them. No other file is promised.

The name of an adapter's folder, `adapters/<name>/`, is the project's name on this Mac.
Its records go to `~/wideawake/<name>/spool`, unless the adapter or a machine list names another place.
The list's `project.id` must be the same name.
Two projects with one name on one Mac would mix their records. So the first use writes the project's folder into `project-folder.json` there, and a use from another folder is refused.

The guide is `docs/guide/dashboard.md` in the repository.
