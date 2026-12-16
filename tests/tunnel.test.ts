// The sidebar's tunnel (tunnel.ts) on the real server in stub mode, with a stand-in cloudflared on the PATH: it starts,
// shows its /mcp address, stops, can't be worked through the tunnel itself, and ends with the server.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const posix = process.platform !== "win32";
let tmp = "";
let bin = "";
let server: ReturnType<typeof Bun.spawn> | undefined;
let base = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = () => ({ Origin: base, "content-type": "application/json" });
const get = async () => (await (await fetch(`${base}/api/tunnel`, { headers: page() })).json()) as any;
const post = (what: string, headers: Record<string, string> = page()) => fetch(`${base}/api/tunnel/${what}`, { method: "POST", headers, body: "{}" });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(ok: () => Promise<boolean> | boolean, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true;
  return false;
}

beforeAll(async () => {
  if (!posix) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-tunnel-"));
  mkdirSync(join(tmp, "data"));
  bin = join(tmp, "bin");
  mkdirSync(bin);
  // Says its address on stderr the way cloudflared does, then stays up like a tunnel would.
  writeFileSync(
    join(bin, "cloudflared"),
    `#!/bin/sh\necho $$ > "${bin}/pid"\necho "$@" > "${bin}/args"\nsleep 0.2\necho "INF |  https://quiet-fox-test.trycloudflare.com  |" >&2\nexec sleep 600\n`,
  );
  chmodSync(join(bin, "cloudflared"), 0o755);
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = probe.port;
  probe.stop(true);
  base = `http://127.0.0.1:${port}`;
  server = Bun.spawn([process.execPath, "server.ts"], {
    cwd: ROOT,
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PORT: String(port), HARMONIA_STUB: "1", HARMONIA_DATA: join(tmp, "data"), HOME: join(tmp, "home") },
  });
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error(`server exited early with ${server.exitCode}`);
    try {
      if ((await fetch(`${base}/`)).ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("server didn't answer GET /");
}, 30_000);

afterAll(() => {
  server?.kill();
  if (existsSync(join(bin, "pid"))) process.kill(Number(readFileSync(join(bin, "pid"), "utf8")), "SIGKILL");
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

test.skipIf(!posix)("the tunnel starts, shows its /mcp address, and stops", async () => {
  expect(await get()).toMatchObject({ state: "off", installed: true });
  const started = (await (await post("start")).json()) as any;
  expect(["starting", "on"]).toContain(started.state);
  expect(await until(async () => (await get()).state === "on")).toBe(true);
  const on = await get();
  expect(on.url).toBe("https://quiet-fox-test.trycloudflare.com");
  expect(on.mcpUrl).toBe("https://quiet-fox-test.trycloudflare.com/mcp");
  expect(readFileSync(join(bin, "args"), "utf8")).toContain(`--url http://127.0.0.1:${new URL(base).port}`);
  const state = (await (await fetch(`${base}/api/state`, { headers: page() })).json()) as any;
  expect(state.tunnel.mcpUrl).toBe(on.mcpUrl);

  const pid = Number(readFileSync(join(bin, "pid"), "utf8"));
  expect(alive(pid)).toBe(true);
  expect(((await (await post("stop")).json()) as any).state).toBe("off");
  expect(await until(() => !alive(pid))).toBe(true);
  rmSync(join(bin, "pid"));
}, 20_000);

test.skipIf(!posix)("start and stop can't be reached through the tunnel", async () => {
  const forwarded = { ...page(), "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.9" };
  expect((await post("start", forwarded)).status).toBe(403);
  expect((await post("stop", forwarded)).status).toBe(403);
  expect((await fetch(`${base}/api/tunnel`, { headers: forwarded })).status).toBe(403);
  expect((await get()).state).toBe("off");
});

test.skipIf(!posix)("without cloudflared, start says how to install it", async () => {
  // A real cloudflared where Homebrew puts it would be found, so this only runs on a computer without one.
  if (["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"].some(existsSync)) return;
  const script = join(bin, "cloudflared");
  const saved = readFileSync(script, "utf8");
  rmSync(script);
  try {
    expect((await get()).installed).toBe(false);
    const res = await post("start");
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain("brew install cloudflared");
  } finally {
    writeFileSync(script, saved);
    chmodSync(script, 0o755);
  }
});

test.skipIf(!posix)("the tunnel ends when the server does", async () => {
  await post("start");
  expect(await until(async () => (await get()).state === "on")).toBe(true);
  const pid = Number(readFileSync(join(bin, "pid"), "utf8"));
  server!.kill("SIGTERM");
  await server!.exited;
  expect(await until(() => !alive(pid))).toBe(true);
  rmSync(join(bin, "pid"));
}, 20_000);
