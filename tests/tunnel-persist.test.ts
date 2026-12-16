// The tunnel across restarts and with a hand-edited or odd domain (tunnel.ts, server.ts), on the real server in stub mode
// with a stand-in cloudflared: a tunnel left open comes back after a restart, a stopped one doesn't, bad settings never
// reach cloudflared, a record made under another name is refused, and `tunnel list` is read from stdout only.
import { afterEach, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const posix = process.platform !== "win32";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let tmp = "";
let bin = "";
let server: ReturnType<typeof Bun.spawn> | undefined;
let base = "";
const page = () => ({ Origin: base, "content-type": "application/json" });
const get = async () => (await (await fetch(`${base}/api/tunnel`, { headers: page() })).json()) as any;
const post = (what: string, body: unknown = {}) => fetch(`${base}/api/tunnel/${what}`, { method: "POST", headers: page(), body: JSON.stringify(body) });
const calls = () => (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").trim().split("\n") : []);
const settingsFile = () => join(tmp, "data", "settings.json");
const saved = () => JSON.parse(readFileSync(settingsFile(), "utf8"));
async function until(ok: () => Promise<boolean> | boolean, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true;
  return false;
}

async function startServer(settings: Record<string, unknown> | undefined) {
  if (settings) writeFileSync(settingsFile(), JSON.stringify(settings));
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
}

async function stopServer() {
  server?.kill("SIGTERM");
  await server?.exited;
  server = undefined;
}

beforeAll(() => {
  if (!posix) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-persist-"));
  bin = join(tmp, "bin");
  mkdirSync(bin);
  const cf = join(tmp, "home", ".cloudflared");
  mkdirSync(cf, { recursive: true });
  writeFileSync(join(cf, "cert.pem"), "cert");
  writeFileSync(join(cf, "11111111-2222-3333-4444-555555555555.json"), "{}");
  // `list` writes a log line with a [ in it to stderr and the JSON to stdout. `route dns` names the record it makes: the
  // hostname's own, except for one outside the account's domain, which lands under the zone's name.
  writeFileSync(
    join(bin, "cloudflared"),
    `#!/bin/sh
echo "$@" >> "${bin}/calls"
case "$*" in
  *"tunnel list"*)
    echo "2026-01-01T00:00:00Z INF [cloudflared] listing tunnels [1]" >&2
    echo '[{"id":"11111111-2222-3333-4444-555555555555","name":"harmonia"}]'; exit 0 ;;
  *"tunnel create"*) echo "Created tunnel harmonia with id 11111111-2222-3333-4444-555555555555"; exit 0 ;;
  *"route dns"*)
    h=$(echo "$*" | awk '{print $NF}')
    case "$h" in *outside.org) h="$h.example.com" ;; *again.org) echo "INF $h.example.com is already configured to route to your tunnel tunnelID=11111111" >&2; exit 0 ;; esac
    echo "INF Added CNAME $h which will route to this tunnel tunnel=11111111" >&2; exit 0 ;;
  *" run "*) echo $$ > "${bin}/pid"; echo "INF Registered tunnel connection connIndex=0" >&2; while :; do sleep 1; done ;;
  *) echo $$ > "${bin}/pid"; echo "INF |  https://quiet-fox-test.trycloudflare.com  |" >&2; while :; do sleep 1; done ;;
esac
`,
  );
  chmodSync(join(bin, "cloudflared"), 0o755);
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  mkdirSync(join(tmp, "data"));
});

afterEach(async () => {
  await stopServer();
  if (existsSync(join(bin, "pid"))) {
    try {
      process.kill(Number(readFileSync(join(bin, "pid"), "utf8")), "SIGKILL");
    } catch {}
    rmSync(join(bin, "pid"));
  }
  rmSync(settingsFile(), { force: true });
  rmSync(join(bin, "calls"), { force: true });
});

test.skipIf(!posix)("a tunnel left open comes back after a restart; a stopped one stays off", async () => {
  await startServer(undefined);
  expect((await post("start")).status).toBe(200);
  expect(saved().tunnelOn).toBe(true);
  expect(await until(async () => (await get()).state === "on")).toBe(true);
  await stopServer(); // a restart: the exit handler ends cloudflared but doesn't clear tunnelOn
  expect(saved().tunnelOn).toBe(true);

  await startServer(undefined);
  expect(await until(async () => (await get()).state === "on")).toBe(true); // nobody clicked
  await post("stop");
  expect(saved().tunnelOn).toBeUndefined();
  await stopServer();

  await startServer(undefined);
  await sleep(1000);
  expect((await get()).state).toBe("off");
}, 60_000);

test.skipIf(!posix)("a domain edited by hand to something odd never reaches cloudflared", async () => {
  await startServer({ tunnelHostname: "mcp.example.com --origincert /etc/passwd", tunnelName: "harmonia" });
  const r = await post("start");
  expect(r.status).toBe(400);
  expect(((await r.json()) as any).error).toContain("aren't valid");
  await stopServer();
  await startServer({ tunnelHostname: "mcp.example.com", tunnelName: "-bad name" });
  expect((await post("start")).status).toBe(400);
  expect(calls()).toEqual([]);
});

test.skipIf(!posix)("a hostname that Cloudflare put under another name is refused, and not saved", async () => {
  await startServer(undefined);
  const r = await post("domain", { hostname: "mcp.outside.org" });
  expect(r.status).toBe(400);
  const msg = ((await r.json()) as any).error as string;
  expect(msg).toContain("mcp.outside.org.example.com");
  expect(msg).toContain("isn't on a domain");
  expect(existsSync(settingsFile())).toBe(false);
  // A second try says "already configured" instead of "Added CNAME", and still names the wrong record.
  const again = await post("domain", { hostname: "mcp.again.org" });
  expect(again.status).toBe(400);
  expect(((await again.json()) as any).error).toContain("mcp.again.org.example.com");
  expect(existsSync(settingsFile())).toBe(false);
  expect((await post("domain", { hostname: "mcp.example.com" })).status).toBe(200);
  expect(saved().tunnelHostname).toBe("mcp.example.com");
});

test.skipIf(!posix)("`tunnel list` is read from stdout, whatever cloudflared logs", async () => {
  await startServer(undefined);
  expect((await post("domain", { hostname: "mcp.example.com" })).status).toBe(200);
  // the tunnel in the list was found and reused: none made
  expect(calls().filter((c) => c.includes("tunnel create"))).toHaveLength(0);
});
