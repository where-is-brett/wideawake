import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { previewDisplay, previewWorld } from "./preview.ts";

const root = join(import.meta.dirname, "..");
const check = readFileSync(join(root, "scripts", "check"), "utf8");
const previewPath = join(root, "scripts", "preview");

function previewText(): string {
  return readFileSync(previewPath, "utf8");
}

const exampleLoop = 'for cfg in examples/adapters/*/deploy/wrangler.toml; do';
const liveLoop = 'for cfg in adapters/*/deploy/wrangler.toml; do';

describe("scripts/check dry runs", () => {
  it("dry-runs the example configurations and any live ones, each in a for loop that skips a literal glob", () => {
    for (const head of [exampleLoop, liveLoop]) {
      const at = check.indexOf(head);
      expect(at, head).toBeGreaterThanOrEqual(0);
      const body = check.slice(at + head.length).replace(/^\s*/, "");
      expect(body.startsWith('[ -f "$cfg" ] || continue'), head).toBe(true);
    }
  });

  it("runs the example loop before the adapters loop", () => {
    const a = check.indexOf(exampleLoop);
    const b = check.indexOf(liveLoop);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThan(a);
  });

  it("no longer fails when no live configuration is found", () => {
    expect(check).not.toContain("no adapters/*/deploy/wrangler.toml found");
    expect(check).not.toMatch(/\bfound\b/);
  });

  it("keeps every dry run's metrics switch, dry-run flag and out folder", () => {
    const lines = check.split("\n").filter((l) => l.includes("wrangler deploy"));
    expect(lines.length).toBe(2);
    for (const line of lines) {
      expect(line).toContain("WRANGLER_SEND_METRICS=false");
      expect(line).toContain("--dry-run");
      expect(line).toContain('--outdir "${TMPDIR:-/tmp}/wideawake-dry/');
    }
  });
});

describe("scripts/check names an adapter that has no deploy configuration", () => {
  const made: string[] = [];
  afterAll(() => {
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });

  it("prints one line for an adapter with an index and no deploy/wrangler.toml, none for a deployed one, and exits 0", () => {
    const tmp = mkdtempSync(join(tmpdir(), "check-undeployed-"));
    made.push(tmp);
    mkdirSync(join(tmp, "scripts"));
    copyFileSync(join(root, "scripts", "check"), join(tmp, "scripts", "check"));
    chmodSync(join(tmp, "scripts", "check"), 0o755);
    mkdirSync(join(tmp, "adapters", "not-yet"), { recursive: true });
    writeFileSync(join(tmp, "adapters", "not-yet", "index.ts"), "");
    mkdirSync(join(tmp, "adapters", "live", "deploy"), { recursive: true });
    writeFileSync(join(tmp, "adapters", "live", "index.ts"), "");
    writeFileSync(join(tmp, "adapters", "live", "deploy", "wrangler.toml"), "");
    const stubs = join(tmp, "stubs");
    mkdirSync(stubs);
    for (const name of ["npm", "node", "npx"]) {
      writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n");
      chmodSync(join(stubs, name), 0o755);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${stubs}:${process.env.PATH ?? ""}`, TMPDIR: tmp };
    delete env.CHECK_REPORTS;
    const r = spawnSync("/bin/bash", [join(tmp, "scripts", "check")], { encoding: "utf8", env });
    expect(r.status).toBe(0);
    const lines = r.stdout.split("\n").filter((l) => l.includes("has no deploy/wrangler.toml"));
    expect(lines.length).toBe(1);
    expect(lines[0]).toBe("scripts/check: adapters/not-yet has no deploy/wrangler.toml, so it is not dry-run");
    expect(r.stdout).not.toContain("adapters/live has no");
  });
});

describe("scripts/check runs the origins check where there is one", () => {
  const made: string[] = [];
  afterAll(() => {
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });

  // A copy of scripts/check with stubs for npm, node and npx. The node stub says what it was asked to run,
  // and plays the extra check: a long list, and a flagged line when it is to fail.
  function run(present: boolean, status: number, args: string[] = []) {
    const tmp = mkdtempSync(join(tmpdir(), "check-origins-"));
    made.push(tmp);
    mkdirSync(join(tmp, "scripts"));
    copyFileSync(join(root, "scripts", "check"), join(tmp, "scripts", "check"));
    if (present) writeFileSync(join(tmp, "scripts", "origins.ts"), "");
    const stubs = join(tmp, "stubs");
    mkdirSync(stubs);
    const origins = [
      'if [ "$1" = scripts/origins.ts ]; then',
      ...(status === 0 ? [] : ["  echo 'docs/made-up.md:3: notice: a made-up line'"]),
      "  echo 'known: first.md (own: made up)'",
      "  echo 'known: second.md (own: made up)'",
      "  echo 'not scanned: 4 files'",
      "  echo 'not read: 0 files'",
      `  exit ${status}`,
      "fi",
    ].join("\n");
    for (const name of ["npm", "node", "npx"]) {
      writeFileSync(join(stubs, name), `#!/bin/sh\necho "ran ${name} $1"\n${name === "node" ? origins : ""}\nexit 0\n`);
      chmodSync(join(stubs, name), 0o755);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${stubs}:${process.env.PATH ?? ""}`, TMPDIR: tmp };
    delete env.CHECK_REPORTS;
    const r = spawnSync("/bin/bash", [join(tmp, "scripts", "check"), ...args], { encoding: "utf8", env });
    return { status: r.status, lines: `${r.stdout}${r.stderr}`.split("\n").filter((l) => l !== "") };
  }

  it("without the file, runs nothing of it", () => {
    const r = run(false, 1);
    expect(r.status).toBe(0);
    expect(r.lines.join("\n")).not.toContain("origins");
    expect(r.lines).toContain("ran node scripts/installed-files.ts");
  });

  it("with the file, runs it right after the names check and prints its last lines only", () => {
    for (const args of [[], ["--part", "rest"]]) {
      const r = run(true, 0, args);
      expect(r.status).toBe(0);
      const at = r.lines.indexOf("ran node scripts/no-project-names.ts");
      expect(r.lines.slice(at + 1, at + 4), args.join(" ")).toEqual([
        "not scanned: 4 files",
        "not read: 0 files",
        "ran node scripts/installed-files.ts",
      ]);
    }
  });

  it("when it fails, says what it flagged and stops", () => {
    const r = run(true, 1);
    expect(r.status).toBe(1);
    expect(r.lines).toContain("docs/made-up.md:3: notice: a made-up line");
    expect(r.lines.join("\n")).not.toContain("known:");
    expect(r.lines.join("\n")).not.toContain("installed-files");
  });
});

describe("scripts/preview", () => {
  it("exists, is executable by its owner and starts with the bash shebang", () => {
    const mode = statSync(previewPath).mode;
    expect(mode & 0o100).toBe(0o100);
    expect(previewText().startsWith("#!/usr/bin/env bash")).toBe(true);
  });

  it("starts the harness server on made-up data", () => {
    expect(previewText()).toContain(
      'node scripts/preview.ts --port "${PORT:-8788}"',
    );
  });

  it("the preview's world starts with answering off", async () => {
    const built = await previewDisplay({ now: new Date("2026-12-21T09:00:00Z") });
    if ("refusal" in built) throw new Error(built.refusal);
    const world = await previewWorld(built.display);
    expect(world.env.ANSWERS).not.toBe("on");
    expect(world.env.REGISTRATION).not.toBe("on");
  });

  it("--help prints one line naming the port and the made-up data, and exits 0", () => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.PORT;
    const out = execFileSync(previewPath, ["--help"], { encoding: "utf8", timeout: 10000, env });
    const lines = out.split("\n").filter((l) => l.length > 0);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("8788");
    expect(lines[0]).toContain("made-up");
  });

  it("refuses any other arguments with one stderr line, exit 2 and nothing on stdout", () => {
    for (const args of [["--port", "9000"], ["--help", "extra"]]) {
      const r = spawnSync(previewPath, args, { encoding: "utf8", timeout: 10000 });
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stdout, args.join(" ")).toBe("");
      expect(r.stderr.split("\n").filter((l) => l.length > 0).length, args.join(" ")).toBe(1);
    }
  });
});
