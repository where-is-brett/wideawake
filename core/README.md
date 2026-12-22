This folder is the core: a Node method library with no knowledge of any one project.
It imports only Node modules (`node:`) and its own files by relative path inside `core/`.
Its tests are plain `node:test` files and run with `node --import ./core/scripts/test/isolated-home.mjs --test core/scripts/test/`, which gives them a fresh empty home folder, so no real git configuration is read.
