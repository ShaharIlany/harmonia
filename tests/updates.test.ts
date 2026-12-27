// The over-the-air updater, run for real in a throwaway Harmonia.app against a fake releases API: it downloads, swaps
// the build and exits as the installed app would, all inside a temp folder. Mac only (it uses ditto and codesign).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUNNING = "2.0.0";
const tmp = mkdtempSync(join(tmpdir(), "harmonia-updates-"));
const compiled = join(tmp, "harmonia-server");

/** What the fake GitHub has: its latest release, and what goes wrong. */
const fake = { version: RUNNING, offline: false, badChecksum: false, downloads: 0 };

const bundle = (dir: string, version: string) => {
  const app = join(dir, "Harmonia.app");
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents", "MacOS", "Harmonia"), "#!/bin/sh\n");
  chmodSync(join(app, "Contents", "MacOS", "Harmonia"), 0o755);
  writeFileSync(join(app, "Contents", "Resources", "build.json"), JSON.stringify({ version, commit: `commit-${version}`, repo: "o/r", branch: "main", builtAt: "" }));
  return app;
};

const zip = (version: string) => {
  const path = join(tmp, `${version}.zip`);
  const app = bundle(join(tmp, `release-${version}`), version);
  if (Bun.spawnSync(["ditto", "-c", "-k", "--keepParent", app, path]).exitCode !== 0) throw new Error("ditto failed");
  return readFileSync(path);
};

let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  if (process.platform !== "darwin") return;
  const built = Bun.spawnSync([process.execPath, "build", "--compile", join(import.meta.dir, "updates-app.ts"), "--outfile", compiled]);
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (fake.offline) return new Response("offline", { status: 500 });
      const [, version] = path.match(/^\/asset\/([\d.]+)/) ?? [];
      if (version) {
        const data = zip(version);
        if (path.endsWith(".sha256")) return new Response(fake.badChecksum ? "0".repeat(64) : createHash("sha256").update(data).digest("hex"));
        fake.downloads++;
        return new Response(data);
      }
      const asset = (name: string) => ({ name, size: 1, browser_download_url: `${server.url}asset/${fake.version}/${name}` });
      return Response.json({ tag_name: `v${fake.version}`, body: "* something new", assets: [asset("Harmonia-arm64.zip"), asset("Harmonia-arm64.zip.sha256")] });
    },
  });
});
afterAll(() => {
  server?.stop(true);
  rmSync(tmp, { recursive: true, force: true });
});

const git = (repo: string, ...args: string[]) => {
  const p = Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args]);
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout.toString().trim();
};

/** A repo to update from source: its build.sh writes the app, stamped with the commit it was built from. */
function sourceRepo() {
  const repo = mkdtempSync(join(tmp, "repo-"));
  mkdirSync(join(repo, "macapp"));
  writeFileSync(
    join(repo, "macapp", "build.sh"),
    `set -e
mkdir -p build/Harmonia.app/Contents/MacOS build/Harmonia.app/Contents/Resources
touch build/Harmonia.app/Contents/MacOS/Harmonia
printf '{"version":"${RUNNING}","commit":"%s","repo":"o/r","branch":"main","builtAt":""}' "$(git rev-parse HEAD)" > build/Harmonia.app/Contents/Resources/build.json
`,
  );
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "add", "macapp/build.sh");
  git(repo, "commit", "--quiet", "-m", "one");
  return repo;
}

/** A fresh installed app on RUNNING, with its own data folder. `repo`: it follows that repo's commits instead. */
function installed(repo?: string) {
  Object.assign(fake, { version: RUNNING, offline: false, badChecksum: false, downloads: 0 });
  const dir = mkdtempSync(join(tmp, "install-"));
  const app = bundle(dir, RUNNING);
  const exe = join(app, "Contents", "Resources", "harmonia-server");
  cpSync(compiled, exe);
  const buildJson = join(app, "Contents", "Resources", "build.json");
  if (repo) {
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data", "settings.json"), JSON.stringify({ updateFrom: "source", updateRepo: repo }));
    writeFileSync(buildJson, JSON.stringify({ version: RUNNING, commit: git(repo, "rev-parse", "HEAD"), repo, branch: "main", builtAt: "" }));
  }
  const env: Record<string, string | undefined> = { ...process.env, HOME: join(dir, "home"), HARMONIA_DATA: join(dir, "data"), HARMONIA_RELEASES_API: server.url.href.replace(/\/$/, "") };
  delete env.HARMONIA_STUB;
  const p = Bun.spawn([exe], { env, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const lines = p.stdout.getReader();
  let buffer = "";
  /** The status after a command; undefined when the app exited instead (it restarted). */
  const tell = async (command: "check" | "apply"): Promise<any> => {
    p.stdin.write(command + "\n");
    p.stdin.flush();
    while (!buffer.includes("\n")) {
      const { value, done } = await lines.read();
      if (done) return undefined;
      buffer += new TextDecoder().decode(value);
    }
    const [line, ...rest] = buffer.split("\n");
    buffer = rest.join("\n");
    return JSON.parse(line);
  };
  return {
    tell,
    /**
     * True when the app exits to reopen itself on a new build; false when it's still running after `wait`. An install
     * takes a while on a busy machine, so a test that expects one waits long; it returns as soon as the app exits.
     */
    restarted: async (wait = 30_000) => (await Promise.race([p.exited, Bun.sleep(wait)])) === 75,
    onDisk: (key: "version" | "commit" = "version") => JSON.parse(readFileSync(buildJson, "utf8"))[key],
    log: () => readFileSync(join(dir, "data", "update.log"), "utf8"),
    stop: () => p.kill(),
  };
}

const run = (name: string, body: (app: ReturnType<typeof installed>) => Promise<void>) =>
  test(name, async () => {
    const app = installed();
    try {
      await body(app);
    } finally {
      app.stop();
    }
  }, 60_000);

describe.skipIf(process.platform !== "darwin")("updates", () => {
  run("Try again after a failed check never reinstalls the running version", async (app) => {
    await app.tell("check");
    fake.offline = true;
    await app.tell("check");
    fake.offline = false;
    const s = await app.tell("apply");
    expect(await app.restarted(3000)).toBe(false);
    expect(fake.downloads).toBe(0);
    expect(s).toMatchObject({ state: "idle" });
    expect(s.error).toBeUndefined();
    expect(app.log()).toContain("update requested");
  });

  run("a failed check is not a failed update", async (app) => {
    fake.offline = true;
    const s = await app.tell("check");
    expect(s).toMatchObject({ state: "idle", checkError: expect.stringContaining("500") });
    expect(app.log()).toContain("check failed: GitHub answered 500");
    fake.offline = false;
    expect((await app.tell("check")).checkError).toBeUndefined();
  });

  run("a failed check keeps an update that's ready", async (app) => {
    fake.version = "2.0.1";
    expect((await app.tell("check")).state).toBe("ready");
    fake.offline = true;
    expect(await app.tell("check")).toMatchObject({ state: "ready", latestVersion: "2.0.1", checkError: expect.any(String) });
    await app.tell("apply");
    expect(await app.restarted()).toBe(true);
    expect(app.onDisk()).toBe("2.0.1");
  });

  run("a failed download stays retryable, through later checks too", async (app) => {
    Object.assign(fake, { version: "2.0.1", badChecksum: true });
    expect((await app.tell("check")).state).toBe("failed");
    expect((await app.tell("check")).state).toBe("failed");
    fake.offline = true;
    expect((await app.tell("check")).state).toBe("failed");
    const offline = await app.tell("apply");
    expect(offline.error).toContain("Couldn't check for updates");
    Object.assign(fake, { offline: false, badChecksum: false });
    await app.tell("apply");
    expect(await app.restarted()).toBe(true);
    expect(app.onDisk()).toBe("2.0.1");
  });

  test("from source: no rebuild of the running commit after a failed check, and a new commit still installs", async () => {
    const repo = sourceRepo();
    const app = installed(repo);
    try {
      expect((await app.tell("check")).state).toBe("idle");
      renameSync(repo, `${repo}-gone`);
      expect(await app.tell("check")).toMatchObject({ state: "idle", checkError: expect.any(String) });
      renameSync(`${repo}-gone`, repo);
      expect((await app.tell("apply")).error).toBeUndefined();
      expect(await app.restarted(3000)).toBe(false);
      expect(app.log()).not.toContain("building");
      git(repo, "commit", "--quiet", "--allow-empty", "-m", "two");
      expect((await app.tell("check")).state).toBe("ready");
      await app.tell("apply");
      expect(await app.restarted()).toBe(true);
      expect(app.onDisk("commit")).toBe(git(repo, "rev-parse", "HEAD"));
    } finally {
      app.stop();
    }
  }, 60_000);

  run("a normal update downloads and installs", async (app) => {
    fake.version = "2.1.0";
    expect(await app.tell("check")).toMatchObject({ state: "ready", latestVersion: "2.1.0" });
    await app.tell("apply");
    expect(await app.restarted()).toBe(true);
    expect(app.onDisk()).toBe("2.1.0");
  });
});
