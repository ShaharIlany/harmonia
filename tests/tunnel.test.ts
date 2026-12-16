// The sidebar's tunnel (tunnel.ts) on the real server in stub mode, with a stand-in cloudflared on the PATH: it starts,
// shows its /mcp address, reaches only /mcp, stops, can't be worked through a tunnel, and doesn't outlive the server.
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
const pidNow = () => Number(readFileSync(join(bin, "pid"), "utf8"));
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

async function startServer() {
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
}

beforeAll(async () => {
  if (!posix) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-tunnel-"));
  mkdirSync(join(tmp, "data"));
  bin = join(tmp, "bin");
  mkdirSync(bin);
  // Says its address on stderr the way cloudflared does (after the line naming the service's own address), then stays up
  // like a tunnel would.
  writeFileSync(
    join(bin, "cloudflared"),
    `#!/bin/sh\necho $$ > "${bin}/pid"\necho "$@" > "${bin}/args"\nsleep 0.2\necho "ERR failed to request quick Tunnel: https://api.trycloudflare.com/tunnel" >&2\necho "INF |  https://quiet-fox-test.trycloudflare.com  |" >&2\nwhile :; do sleep 1; done\n`,
  );
  chmodSync(join(bin, "cloudflared"), 0o755);
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  await startServer();
}, 30_000);

afterAll(() => {
  server?.kill();
  if (existsSync(join(bin, "pid"))) process.kill(pidNow(), "SIGKILL");
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

test.skipIf(!posix)("the tunnel starts, shows its address (not the service's), reaches only /mcp, and stops", async () => {
  expect(await get()).toMatchObject({ state: "off", installed: true });
  const started = (await (await post("start")).json()) as any;
  expect(["starting", "on"]).toContain(started.state);
  expect(await until(async () => (await get()).state === "on")).toBe(true);
  const on = await get();
  expect(on.url).toBe("https://quiet-fox-test.trycloudflare.com");
  expect(on.mcpUrl).toBe("https://quiet-fox-test.trycloudflare.com/mcp");
  const state = (await (await fetch(`${base}/api/state`, { headers: page() })).json()) as any;
  expect(state.tunnel.mcpUrl).toBe(on.mcpUrl);

  // cloudflared forwards to a listener of its own, which has /mcp and nothing else.
  const target = readFileSync(join(bin, "args"), "utf8").match(/--url (http:\/\/127\.0\.0\.1:\d+)/)![1];
  expect(target).not.toBe(base);
  expect((await fetch(`${target}/api/state`, { headers: page() })).status).toBe(404);
  expect((await fetch(`${target}/ws`, { headers: { Origin: base, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" } })).status).toBe(404);
  expect((await fetch(`${target}/`)).status).toBe(404);
  expect((await fetch(`${target}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
  const { token } = (await (await fetch(`${base}/api/senders`, { method: "POST", headers: page(), body: JSON.stringify({ name: "Via tunnel" }) })).json()) as any;
  const listed = await fetch(`${target}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(listed.status).toBe(200);

  const pid = pidNow();
  expect(alive(pid)).toBe(true);
  expect(((await (await post("stop")).json()) as any).state).toBe("off");
  expect(await until(() => !alive(pid))).toBe(true);
  expect(await fetch(`${target}/mcp`, { method: "POST" }).then(() => "open", () => "closed")).toBe("closed");
  rmSync(join(bin, "pid"));
}, 20_000);

test.skipIf(!posix)("start, stop and the WebSocket can't be reached through a tunnel", async () => {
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
  const pid = pidNow();
  server!.kill("SIGTERM");
  await server!.exited;
  expect(await until(() => !alive(pid))).toBe(true);
  rmSync(join(bin, "pid"));
}, 20_000);

test.skipIf(!posix)("cloudflared ends with a server that crashed", async () => {
  await startServer();
  await post("start");
  expect(await until(async () => (await get()).state === "on")).toBe(true);
  const pid = pidNow();
  server!.kill("SIGKILL"); // no exit handler runs
  await server!.exited;
  expect(await until(() => !alive(pid))).toBe(true);
  rmSync(join(bin, "pid"));
}, 40_000);
