// The tunnel's own domain (tunnel.ts) on the real server in stub mode, with a stand-in cloudflared on the PATH that
// answers `tunnel login`, `list`, `create`, `route dns` and `run` the way the real one does: login stores a certificate,
// a hostname makes a named tunnel and its DNS record, and the tunnel then runs by name, not as a quick tunnel.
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
const post = (what: string, body: unknown = {}) => fetch(`${base}/api/tunnel/${what}`, { method: "POST", headers: page(), body: JSON.stringify(body) });
const calls = () => (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").trim().split("\n") : []);
const saved = () => JSON.parse(readFileSync(join(tmp, "data", "settings.json"), "utf8"));
async function until(ok: () => Promise<boolean> | boolean, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true;
  return false;
}

beforeAll(async () => {
  if (!posix) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-domain-"));
  mkdirSync(join(tmp, "data"));
  bin = join(tmp, "bin");
  mkdirSync(bin);
  const cf = join(tmp, "home", ".cloudflared");
  // Records each call. `list` knows a tunnel once `create` has made it; a hostname called taken.example.com is refused.
  writeFileSync(
    join(bin, "cloudflared"),
    `#!/bin/sh
echo "$@" >> "${bin}/calls"
case "$*" in
  "tunnel login")
    echo "Please open the following URL: https://dash.cloudflare.com/argotunnel?aud=&callback=x" >&2
    sleep 0.5; mkdir -p "${cf}"; echo cert > "${cf}/cert.pem"; exit 0 ;;
  *"tunnel list"*)
    if [ -f "${bin}/made" ]; then echo '[{"id":"11111111-2222-3333-4444-555555555555","name":"harmonia"}]'; else echo 'null'; fi; exit 0 ;;
  *"tunnel create"*)
    touch "${bin}/made"; echo '{}' > "${cf}/11111111-2222-3333-4444-555555555555.json"
    echo "Created tunnel harmonia with id 11111111-2222-3333-4444-555555555555"; exit 0 ;;
  *"route dns"*taken.example.com*)
    echo "ERR Failed to add route: An A, AAAA, or CNAME record with that host already exists." >&2; exit 1 ;;
  *"route dns"*) echo "INF Added CNAME $(echo "$*" | awk '{print $NF}') which will route to this tunnel" >&2; exit 0 ;;
  *" run "*)
    echo $$ > "${bin}/pid"; echo "INF Registered tunnel connection connIndex=0" >&2
    while :; do sleep 1; done ;;
  *)
    echo $$ > "${bin}/pid"; echo "INF |  https://quiet-fox-test.trycloudflare.com  |" >&2
    while :; do sleep 1; done ;;
esac
`,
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
    try {
      if ((await fetch(`${base}/`)).ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("server didn't answer GET /");
}, 30_000);

afterAll(() => {
  server?.kill();
  if (existsSync(join(bin, "pid"))) {
    try {
      process.kill(Number(readFileSync(join(bin, "pid"), "utf8")), "SIGKILL");
    } catch {}
  }
  rmSync(tmp, { recursive: true, force: true });
});

test.skipIf(!posix)("a domain can't be set before logging in with Cloudflare", async () => {
  expect(await get()).toMatchObject({ installed: true, loggedIn: false });
  const r = await post("domain", { hostname: "mcp.example.com" });
  expect(r.status).toBe(400);
  expect(((await r.json()) as any).error).toContain("Log in with Cloudflare");
  expect(calls()).toEqual([]);
});

test.skipIf(!posix)("login runs cloudflared's login, shows its page, and ends logged in", async () => {
  const r = (await (await post("login")).json()) as any;
  expect(r.login).toBe("waiting");
  expect(await until(async () => (await get()).loginUrl?.startsWith("https://dash.cloudflare.com/") === true)).toBe(true);
  expect(await until(async () => (await get()).loggedIn === true)).toBe(true);
  expect((await get()).login).toBeUndefined();
  // logged in already: no second login
  expect((await post("login")).status).toBe(400);
});

test.skipIf(!posix)("a hostname makes the tunnel and its DNS record, and is saved; a refused one isn't", async () => {
  const bad = await post("domain", { hostname: "not a host" });
  expect(bad.status).toBe(400);
  const taken = await post("domain", { hostname: "taken.example.com" });
  expect(taken.status).toBe(400);
  expect(((await taken.json()) as any).error).toContain("already exists");
  expect(existsSync(join(tmp, "data", "settings.json"))).toBe(false);

  const ok = (await (await post("domain", { hostname: "MCP.Example.com" })).json()) as any;
  expect(ok.hostname).toBe("mcp.example.com");
  expect(saved().tunnelHostname).toBe("mcp.example.com");
  expect(saved().tunnelName).toBeUndefined(); // the default name isn't written
  // the refused try had made the tunnel; the second try reuses it and only adds the DNS record
  expect(calls().filter((c) => c.includes("tunnel create"))).toHaveLength(1);
  expect(calls().filter((c) => c.includes("route dns"))).toHaveLength(2);
});

test.skipIf(!posix)("with a domain the tunnel runs by name to the /mcp-only listener, at the fixed address", async () => {
  await post("start");
  expect(await until(async () => (await get()).state === "on")).toBe(true);
  const on = await get();
  expect(on.mcpUrl).toBe("https://mcp.example.com/mcp");
  const run = calls().at(-1)!;
  expect(run).toMatch(/^tunnel --no-autoupdate run --url http:\/\/127\.0\.0\.1:\d+ harmonia$/);
  const target = run.match(/--url (http:\/\/127\.0\.0\.1:\d+)/)![1];
  expect(target).not.toBe(base);
  expect((await fetch(`${target}/api/state`)).status).toBe(404);
  expect((await fetch(`${target}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
  // the domain can't be changed while it runs
  expect((await post("domain", { hostname: "other.example.com" })).status).toBe(400);
  await post("stop");
  expect((await get()).state).toBe("off");
});

test.skipIf(!posix)("clearing the domain goes back to a quick tunnel", async () => {
  const cleared = (await (await post("domain", { hostname: "" })).json()) as any;
  expect(cleared.hostname).toBeUndefined();
  expect(saved().tunnelHostname).toBeUndefined();
  await post("start");
  expect(await until(async () => (await get()).state === "on")).toBe(true);
  expect((await get()).mcpUrl).toBe("https://quiet-fox-test.trycloudflare.com/mcp");
  expect(calls().at(-1)).toMatch(/^tunnel --no-autoupdate --url http:\/\/127\.0\.0\.1:\d+$/);
  await post("stop");
});

test.skipIf(!posix)("login and domain can't be reached through a tunnel", async () => {
  const forwarded = { ...page(), "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.9" };
  for (const what of ["login", "domain"]) expect((await fetch(`${base}/api/tunnel/${what}`, { method: "POST", headers: forwarded, body: "{}" })).status).toBe(403);
});
