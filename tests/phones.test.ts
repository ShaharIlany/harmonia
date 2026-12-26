// Phone access (phones.ts) on the real server in stub mode: pairing, what a paired phone gets and may not do, and what
// everyone else on the network, or a web page in a browser there, gets. Each attack named in docs/ios.md has a test here.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { macOnly } from "../phones";

const ROOT = join(import.meta.dir, "..");
const posix = process.platform !== "win32";
let tmp = "";
let bin = "";
let server: ReturnType<typeof Bun.spawn> | undefined;
let mac = ""; // the Mac's own page
let net = ""; // the phones' listener
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => Promise<unknown> | unknown, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await ok()) return true;
  return false;
}

const SLACK_CODE = "slack-code-7391";
const JSON_TYPE = { "content-type": "application/json" };
const here = () => ({ Origin: mac, ...JSON_TYPE });
/** A call from the page on the Mac: its status and body. */
async function atMac(path: string, body?: unknown) {
  const r = await fetch(`${mac}${path}`, body === undefined ? { headers: here() } : { method: "POST", headers: here(), body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
}
/** A call to the phones' listener with whatever headers. */
async function call(path: string, headers: Record<string, string> = {}, body?: unknown, base = net) {
  const r = await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { ...JSON_TYPE, ...headers }, body: JSON.stringify(body) });
  const text = await r.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: r.status, body: parsed, headers: r.headers };
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const cookie = (token: string) => ({ cookie: `harmonia_device=${token}` });
const newCode = async () => (await atMac("/api/mobile/pair/start", {})).body.pairing.code as string;
const pairWith = (code: string, name = "Alex's iPhone", headers = {}) => call("/mobile/pair", headers, { code, name, platform: "ios", model: "iPhone18,1" });
async function newPhone(name?: string) {
  const r = await pairWith(await newCode(), name);
  expect(r.status).toBe(200);
  return r.body as { token: string; device: { id: string; name: string } };
}
/** Opens a WebSocket and waits for it to open or fail. */
function socket(url: string, headers: Record<string, string>) {
  const got: any[] = [];
  const ws = new WebSocket(url, { headers } as any);
  ws.onmessage = (e) => void got.push(JSON.parse(String(e.data)));
  const opened = new Promise<boolean>((done) => {
    ws.onopen = () => done(true);
    ws.onerror = () => done(false);
    ws.addEventListener("close", () => done(false));
  });
  const closed = new Promise<number>((done) => ws.addEventListener("close", (e) => done(e.code)));
  return { ws, got, opened, closed };
}
const wsUrl = (base = net) => `${base.replace("http", "ws")}/ws`;
const freePort = () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  const { port } = probe;
  probe.stop(true);
  return port!;
};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "harmonia-phones-"));
  mkdirSync(join(tmp, "data"));
  bin = join(tmp, "bin");
  mkdirSync(bin);
  if (posix) {
    // A stand-in cloudflared (as in tunnel.test.ts): it says an address and stays up.
    writeFileSync(join(bin, "cloudflared"), `#!/bin/sh\necho "$@" > "${bin}/args"\necho "INF |  https://quiet-fox-test.trycloudflare.com  |" >&2\nwhile :; do sleep 1; done\n`);
    chmodSync(join(bin, "cloudflared"), 0o755);
  }
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  // A Slack app that's set up and waits for you to send it its code.
  writeFileSync(join(tmp, "data", "slack.json"), JSON.stringify({ config: { enabled: false, pairCode: SLACK_CODE, teamName: "Acme" }, links: [], asks: [] }));
  const [port, phonePort] = [freePort(), freePort()];
  mac = `http://127.0.0.1:${port}`;
  net = `http://127.0.0.1:${phonePort}`;
  server = Bun.spawn([process.execPath, "server.ts"], {
    cwd: ROOT,
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PORT: String(port), HARMONIA_MOBILE_PORT: String(phonePort), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", HARMONIA_DATA: join(tmp, "data"), USERPROFILE: join(tmp, "home"), HOME: join(tmp, "home"), CLAUDE_CONFIG_DIR: join(tmp, "home", ".claude") },
  });
  expect(await until(() => fetch(`${mac}/`).then((r) => r.ok, () => false), 20_000)).toBe(true);
}, 30_000);

afterAll(() => {
  server?.kill();
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

test("off by default: nothing listens for phones, and no code can be opened", async () => {
  const v = (await atMac("/api/mobile")).body;
  expect(v).toMatchObject({ on: false, tunnel: false, devices: [], pairing: null, addresses: [], apns: { configured: false } });
  expect(await fetch(`${net}/mobile/hello`).then(() => "open", () => "closed")).toBe("closed");
  const r = await atMac("/api/mobile/pair/start", {});
  expect(r.status).toBe(400);
  expect(r.body.error).toContain("Turn phone access on");
  // The Mac's own port says nothing about phones either.
  expect((await fetch(`${mac}/mobile/hello`)).status).toBe(404);
  expect((await fetch(`${mac}/mobile/pair`, { method: "POST", headers: here(), body: "{}" })).status).toBe(404);
});

test("turned on, a phone pairs with the code and gets in; the token is kept only as a hash", async () => {
  const on = await atMac("/api/mobile/on", { on: true });
  expect(on.body.on).toBe(true);
  expect(JSON.parse(readFileSync(join(tmp, "data", "settings.json"), "utf8")).mobileOn).toBe(true);
  expect((await call("/mobile/hello")).body).toMatchObject({ app: "harmonia", user: "Alex", version: "dev", pairing: false });

  const { pairing } = (await atMac("/api/mobile/pair/start", {})).body;
  expect(pairing.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  expect(pairing.expiresAt - Date.now()).toBeGreaterThan(4.5 * 60_000);
  expect(pairing.link).toStartWith(`harmonia://pair?c=${pairing.code}&n=`);
  expect(pairing.qr).toStartWith("<svg");
  expect((await call("/mobile/hello")).body.pairing).toBe(true);

  // Typed by hand: lower case, a dash and a space.
  const typed = `${pairing.code.slice(0, 4).toLowerCase()}- ${pairing.code.slice(4)}`;
  const paired = await pairWith(typed);
  expect(paired.status).toBe(200);
  expect(paired.body.token).toMatch(/^hmp_[A-Za-z0-9_-]{43}$/);
  expect(paired.body.device).toEqual({ id: expect.stringMatching(/^[0-9a-f]{8}$/), name: "Alex's iPhone" });
  expect(paired.body.user).toBe("Alex");

  const file = join(tmp, "data", "devices.json");
  const raw = readFileSync(file, "utf8");
  expect(raw).not.toContain("hmp_");
  if (posix) expect(statSync(file).mode & 0o777).toBe(0o600);

  const state = await call("/api/state", bearer(paired.body.token));
  expect(state.status).toBe(200);
  expect(state.body.device).toEqual(paired.body.device);
  expect((await atMac("/api/state")).body.device).toBeUndefined();
  const list = (await atMac("/api/mobile")).body.devices;
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ id: paired.body.device.id, name: "Alex's iPhone", platform: "ios", model: "iPhone18,1", push: false, online: false });
  expect(list[0].tokenHash).toBeUndefined();
});

test("the page, its files and its API come with the cookie; without a valid token everything is 401", async () => {
  const { token } = await newPhone();
  const html = await call("/", cookie(token));
  expect(html.status).toBe(200);
  expect(html.body).toContain("<title>Harmonia</title>");
  for (const [, src] of html.body.matchAll(/(?:src|href)="(\/[^"]+)"/g)) expect([src, (await call(src, cookie(token))).status]).toEqual([src, 200]);
  expect((await call("/api/state", cookie(token))).body.user).toBe("Alex");

  const NOT_PAIRED = { error: "This phone isn't paired with this Mac." };
  for (const path of ["/", "/app.js", "/api/state", "/api/mobile", "/api/mobile/summary", "/ws", "/mcp", "/mobile/other", "/api/turn/x"])
    for (const headers of [{}, bearer("hmp_nope"), cookie("hmp_nope"), { authorization: `Basic ${btoa("x:y")}` }, bearer("")] as Record<string, string>[]) {
      const r = await call(path, headers);
      expect([path, r.status, r.body]).toEqual([path, 401, NOT_PAIRED]);
    }
  expect((await call("/api/mobile/summary", {}, {})).status).toBe(401);
  // A valid cookie next to a wrong header: the header is what counts.
  expect((await call("/api/state", { ...cookie(token), ...bearer("hmp_nope") })).status).toBe(401);
  // On the phones' listener there's no /mcp and no way to a chat session's tools, whoever asks.
  expect((await call("/mcp", bearer(token), {})).status).toBe(404);
});

test("a request that claims to come from the Mac is a stranger all the same", async () => {
  const claims = { Host: mac.slice(7), Origin: mac, Referer: `${mac}/` };
  expect((await call("/api/state", claims)).status).toBe(401);
  expect((await call("/api/mobile", claims)).status).toBe(401);
  expect((await call("/api/mobile/pair/start", claims, {})).status).toBe(401);
  expect((await call("/api/settings", claims, { mobileTunnel: true })).status).toBe(401);
  expect(await socket(wsUrl(), claims).opened).toBe(false);
  // Nor does saying so help a paired phone past what's only for the Mac.
  const { token } = await newPhone();
  expect((await call("/api/mobile", { ...claims, ...bearer(token) })).status).toBe(403);
  // And what a proxy would add doesn't get anyone in, paired or not, while phones may not come through one.
  for (const h of ["x-forwarded-for", "x-forwarded-host", "forwarded", "cf-connecting-ip", "x-real-ip"]) {
    expect((await call("/mobile/hello", { [h]: "127.0.0.1" })).status).toBe(403);
    expect((await call("/api/state", { [h]: "127.0.0.1", ...bearer(token) })).status).toBe(403);
  }
});

test("guessing the code: five wrong tries end it, also for the right one", async () => {
  const code = await newCode();
  const wrong = code[0] === "A" ? `B${code.slice(1)}` : `A${code.slice(1)}`;
  for (let i = 1; i <= 5; i++) {
    const r = await pairWith(wrong);
    expect(r.status).toBe(403);
    expect(r.body.error).toContain(i < 5 ? "isn't the one on the Mac" : "no longer valid");
  }
  const late = await pairWith(code);
  expect(late.status).toBe(403);
  expect(late.body.error).toContain("No pairing code is open");
  expect((await call("/mobile/hello")).body.pairing).toBe(false);
  expect((await atMac("/api/mobile")).body.pairing).toBeNull();
});

test("a code is for one phone, a new one replaces it, and Cancel closes it", async () => {
  const first = await newCode();
  const second = await newCode();
  expect((await pairWith(first)).status).toBe(403);
  // Two phones with the right code at the same moment: one gets in.
  const both = await Promise.all([pairWith(second), pairWith(second)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
  expect((await pairWith(second)).status).toBe(403);
  const third = await newCode();
  expect((await atMac("/api/mobile/pair/cancel", {})).body.pairing).toBeNull();
  expect((await pairWith(third)).status).toBe(403);
});

test("a web page in a browser on the network can't pair, whatever it knows", async () => {
  const code = await newCode();
  for (const origin of ["https://evil.example", net, "null"]) expect((await pairWith(code, "x", { Origin: origin })).status).toBe(403);
  // What a page can send without the browser asking first is a form or plain text.
  const plain = await fetch(`${net}/mobile/pair`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ code }) });
  expect(plain.status).toBe(403);
  // The browser asks first for JSON, and gets no permission.
  const asked = await fetch(`${net}/mobile/pair`, { method: "OPTIONS", headers: { Origin: "https://evil.example", "access-control-request-method": "POST" } });
  expect(asked.status).toBe(401);
  expect(asked.headers.get("access-control-allow-origin")).toBeNull();
  // Junk and a body that never ends are refused, and none of the above used up a try.
  expect((await fetch(`${net}/mobile/pair`, { method: "POST", headers: JSON_TYPE, body: "not json" })).status).toBe(403);
  expect((await fetch(`${net}/mobile/pair`, { method: "POST", headers: JSON_TYPE, body: JSON.stringify({ code, name: "x".repeat(100_000) }) })).status).toBe(403);
  expect((await pairWith(code)).status).toBe(200);
});

test("DNS rebinding: a page whose name points at the Mac learns nothing and can't pair", async () => {
  const code = await newCode();
  for (const Host of ["evil.example", "evil.example:4750", "192.168.1.5.evil.example"]) {
    const hello = await call("/mobile/hello", { Host });
    expect([Host, hello.status]).toEqual([Host, 403]);
    expect(JSON.stringify(hello.body)).not.toContain("Alex");
    expect((await pairWith(code, "x", { Host })).status).toBe(403);
  }
  for (const Host of ["192.168.1.5:4750", "Alexs-MacBook.local:4750", "alexs-macbook", "mac.tail1234.ts.net:4750"]) expect([Host, (await call("/mobile/hello", { Host })).status]).toEqual([Host, 200]);
  await atMac("/api/mobile/pair/cancel", {});
});

test("with the cookie, only the page's own address may change anything or open the live feed", async () => {
  const { token } = await newPhone();
  const general = (await atMac("/api/state")).body.channels[0].id;
  const send = (headers: Record<string, string>) => call(`/api/channels/${general}/ask-tidy`, { ...cookie(token), ...headers }, {});
  expect((await send({ Origin: net })).status).toBe(200);
  // Another site, no Origin, the Mac's own page, and another web server on the same Mac: cookies don't know about ports.
  const others = [{}, { Origin: "https://evil.example" }, { Origin: "null" }, { Origin: mac }, { Origin: "http://127.0.0.1:3000" }, { Origin: net.replace("http:", "https:") }] as Record<string, string>[];
  for (const h of others) {
    expect([h, (await send(h)).status]).toEqual([h, 403]);
    expect([h, await socket(wsUrl(), { ...cookie(token), ...h }).opened]).toEqual([h, false]);
  }
  const upload = (h: Record<string, string>) => fetch(`${net}/api/channels/${general}/upload`, { method: "POST", headers: { ...cookie(token), "content-type": "application/octet-stream", "x-file-name": "a.txt", ...h }, body: "hi" });
  expect((await upload({})).status).toBe(403);
  expect((await upload({ Origin: net })).status).toBe(200);
  // A form can't be JSON, not even from the right address.
  expect((await fetch(`${net}/api/channels/${general}/ask-tidy`, { method: "POST", headers: { ...cookie(token), Origin: net, "content-type": "text/plain" }, body: "{}" })).status).toBe(403);
  // Native code has the token in a header no web page can add, so it needs no Origin.
  expect((await call(`/api/channels/${general}/ask-tidy`, bearer(token), {})).status).toBe(200);
  const own = socket(wsUrl(), { ...cookie(token), Origin: net });
  expect(await own.opened).toBe(true);
  own.ws.close();
  // Nothing tells a browser that another site may read an answer.
  expect((await call("/api/state", { ...cookie(token), Origin: "https://evil.example" })).headers.get("access-control-allow-origin")).toBeNull();
});

test("what's only for the Mac is refused to a paired phone, and changes nothing", async () => {
  const { token, device } = await newPhone("Curious phone");
  const before = (await atMac("/api/mobile")).body;
  const general = (await atMac("/api/state")).body.channels[0].id;
  await newCode();
  const refused = [
    ["GET", "/api/mobile"], ["POST", "/api/mobile/on"], ["POST", "/api/mobile/tunnel"], ["POST", "/api/mobile/pair/start"], ["POST", "/api/mobile/pair/cancel"],
    ["GET", "/api/mobile/pair/start"], ["POST", `/api/mobile/devices/${before.devices[0].id}/delete`], ["POST", `/api/mobile/devices/${device.id}/test`],
    ["POST", "/api/senders"], ["POST", "/api/senders/0123abcd/token"], ["POST", "/api/senders/0123abcd/delete"], ["POST", "/api/senders/0123abcd"],
    ["POST", "/api/tunnel/start"], ["POST", "/api/tunnel/stop"], ["POST", "/api/tunnel/login"], ["POST", "/api/tunnel/domain"],
    ["POST", "/api/slack/connect"], ["POST", "/api/slack/repair"], ["POST", "/api/slack/teammates/connect"],
    ["POST", "/api/settings"], ["POST", "/api/restart"], ["POST", "/api/update/apply"], ["POST", "/api/cli-auth/login"],
    ["POST", "/api/agents/emily/open-session"], ["POST", `/api/channels/${general}/open-session`], ["POST", `/api/channels/${general}/open-task`],
    ["POST", `/api/channels/${general}/open-folder`], ["POST", `/api/channels/${general}/files/0123456789ab/open`], ["POST", `/api/channels/${general}/files/0123456789ab/reveal`],
    ["POST", "/api/turn/00000000-0000-0000-0000-000000000000/start_job"],
  ];
  for (const [method, path] of refused) {
    const r = await fetch(`${net}${path}`, { method, headers: { ...bearer(token), ...JSON_TYPE }, ...(method === "POST" && { body: JSON.stringify({ on: false, name: "x" }) }) });
    expect([path, r.status, await r.json()]).toEqual([path, 403, { error: "That's only available on the Mac." }]);
  }
  const after = (await atMac("/api/mobile")).body;
  expect(after.on).toBe(true);
  expect(after.devices.map((d: any) => d.id)).toEqual(before.devices.map((d: any) => d.id));
  expect(after.pairing).not.toBeNull(); // still open: the phone couldn't close it, nor see it
  expect((await atMac("/api/senders")).body).toEqual([]);
  // Reading stays: the page shows these.
  for (const path of ["/api/senders", "/api/tunnel", "/api/settings", "/api/slack", "/api/usage/summary", `/api/channels/${general}/messages`]) expect([path, (await call(path, bearer(token))).status]).toEqual([path, 200]);
  await atMac("/api/mobile/pair/cancel", {});
});

// Whoever adds a route decides here whether a phone may use it: a new one that changes something fails this test until
// it's on one of the two lists.
test("every route that changes something is either for phones too or for the Mac only", () => {
  const source = readFileSync(join(ROOT, "server.ts"), "utf8");
  const handler = source.slice(source.indexOf("const app = {"));
  const expand = (re: string): string[] => {
    // The routes are written as `p === "/api/x"` or as a regex whose groups are ids or lists of words.
    let out = [re.replace(/\\\//g, "/").replace(/^\^|\$$/g, "").replace(/\(\?:/g, "(").replace(/\(\[[^\]]+\](?:\+|\{\d+\})\)/g, "x1")];
    for (let again = true; again; ) {
      again = false;
      out = out.flatMap((p) => {
        const g = p.match(/\(([^()]*)\)(\?)?/);
        if (!g) return [p];
        again = true;
        return [...g[1].split("|"), ...(g[2] ? [""] : [])].map((w) => p.replace(g[0], () => w));
      });
    }
    return out;
  };
  const paths = [...[...handler.matchAll(/p === "(\/api\/[^"]+)"(?: && p !== "[^"]+")?([^\n]{0,8})/g)].filter((m) => m[2].includes("post") && !m[2].includes("!post")).map((m) => m[1]), ...[...handler.matchAll(/p\.match\(\/(\^\\\/api[^\n]*?)\/\)/g)].flatMap((m) => expand(m[1]))];
  expect(paths.length).toBeGreaterThan(50);
  const forPhones = paths.filter((p) => !macOnly("POST", p)).sort();
  const word = (p: string) => p.replace(/^\/api\//, "").replace(/x1/g, "·");
  expect([...new Set(forPhones.map(word))]).toEqual([
    "agents/·", "agents/·/memories/·", "agents/·/reset-session", "channels",
    ...["ask", "ask-split", "ask-tidy", "continue", "feedback"].map((w) => `channels/·/${w}`),
    "channels/·/files/·", "channels/·/jobs/·/transcript",
    ...["messages", "permission", "permission-mode", "react", "retry", "status", "stop", "stop-job", "task", "tools", "upload"].map((w) => `channels/·/${w}`),
    "dms/·", "folder-check", "update/check", "usage",
  ]);
});

test("a phone sends, sees the answer live, and answers a permission card; it never sees the pairing code", async () => {
  const { token, device } = await newPhone("Live phone");
  const feed = socket(wsUrl(), bearer(token));
  expect(await feed.opened).toBe(true);
  const page = socket(wsUrl(mac), { Origin: mac });
  expect(await page.opened).toBe(true);
  expect(await until(async () => (await atMac("/api/mobile")).body.devices.find((d: any) => d.id === device.id).online)).toBe(true);

  const general = (await call("/api/state", bearer(token))).body.channels[0].id;
  expect((await call(`/api/channels/${general}/messages`, bearer(token), { text: "@Elliot start a job, stub-permission" })).status).toBe(200);
  expect(await until(() => feed.got.some((e) => e.type === "message" && e.message.kind === "permission"))).toBe(true);
  const card = feed.got.find((e) => e.message?.kind === "permission").message;
  const waiting = (await call("/api/mobile/summary", bearer(token))).body.waiting;
  expect(waiting.find((w: any) => w.id === card.id)).toMatchObject({ kind: "permission", agent: "Elliot", channel: "#general", channelId: general, text: "wants to use Bash: bun test" });
  expect((await call(`/api/channels/${general}/permission`, bearer(token), { messageId: card.id, decision: "denied" })).status).toBe(200);
  expect(await until(() => feed.got.some((e) => e.type === "update" && e.message.id === card.id && e.message.meta.permission.status === "denied"))).toBe(true);

  // The code goes to the page at the Mac and not to the phone's.
  const code = await newCode();
  expect(await until(() => page.got.some((e) => e.type === "phones" && e.phones.pairing?.code === code))).toBe(true);
  await sleep(200);
  expect(JSON.stringify(feed.got)).not.toContain(code);
  expect(feed.got.some((e) => e.type === "phones")).toBe(false);
  await atMac("/api/mobile/pair/cancel", {});
  page.ws.close();
  feed.ws.close();
  expect(await until(async () => !(await atMac("/api/mobile")).body.devices.find((d: any) => d.id === device.id).online)).toBe(true);
}, 30_000);

test("a phone isn't shown Slack's pairing code either, which would let someone else in there", async () => {
  const { token } = await newPhone();
  const feed = socket(wsUrl(), bearer(token));
  const page = socket(wsUrl(mac), { Origin: mac });
  expect((await feed.opened) && (await page.opened)).toBe(true);
  for (const path of ["/api/state", "/api/slack"]) {
    expect((await atMac(path)).body.slack.pairCode).toBe(SLACK_CODE);
    const seen = (await call(path, bearer(token))).body;
    expect(seen.slack.team).toBe("Acme");
    expect(JSON.stringify(seen)).not.toContain(SLACK_CODE);
  }
  // A new code goes out as an event.
  const code = (await atMac("/api/slack/repair", {})).body.slack.pairCode;
  expect(code).toBeTruthy();
  expect(await until(() => [page, feed].every((x) => x.got.some((e) => e.type === "slack")))).toBe(true);
  expect(JSON.stringify(page.got)).toContain(code);
  expect(JSON.stringify(feed.got)).not.toContain(code);
  page.ws.close();
  feed.ws.close();
});

test("a removed phone is out at once: its connection, its token and its cookie", async () => {
  const { token, device } = await newPhone("Lost phone");
  const kept = await newPhone("Kept phone");
  const feed = socket(wsUrl(), bearer(token));
  const other = socket(wsUrl(), bearer(kept.token));
  expect(await feed.opened).toBe(true);
  expect(await other.opened).toBe(true);
  expect((await atMac(`/api/mobile/devices/${device.id}/delete`, {})).body.devices.some((d: any) => d.id === device.id)).toBe(false);
  expect(await feed.closed).toBe(1008);
  expect((await call("/api/state", bearer(token))).status).toBe(401);
  expect((await call("/", cookie(token))).status).toBe(401);
  expect(await socket(wsUrl(), bearer(token)).opened).toBe(false);
  expect(other.ws.readyState).toBe(WebSocket.OPEN);
  other.ws.close();
  expect((await atMac(`/api/mobile/devices/${device.id}/delete`, {})).status).toBe(404);
});

test("the Mac's own port treats a phone's token as nothing, and the panel is for the page on it only", async () => {
  const { token } = await newPhone();
  const get = (path: string, headers: Record<string, string>) => fetch(`${mac}${path}`, { headers }).then((r) => r.status);
  expect(await get("/api/state", { Host: "evil.example", ...bearer(token) })).toBe(403);
  expect(await get("/api/mobile", { Host: "evil.example" })).toBe(403);
  expect(await get("/api/mobile", { "cf-connecting-ip": "203.0.113.9", ...bearer(token) })).toBe(403);
  for (const path of ["on", "tunnel", "pair/start", "pair/cancel"]) {
    const from = (headers: Record<string, string>) => fetch(`${mac}/api/mobile/${path}`, { method: "POST", headers, body: '{"on":true}' }).then((r) => r.status);
    expect(await from({ Origin: "https://evil.example", ...JSON_TYPE })).toBe(403);
    expect(await from({ ...JSON_TYPE })).toBe(403);
    expect(await from({ Origin: mac, "content-type": "text/plain" })).toBe(403);
    // A page a phone's address serves isn't the Mac's page either.
    expect(await from({ Origin: net, ...JSON_TYPE, ...cookie(token) })).toBe(403);
  }
  expect((await atMac("/api/mobile")).body).toMatchObject({ tunnel: false, pairing: null });
  // The phone's own API is for phones: at the Mac there's no phone to answer for.
  expect((await atMac("/api/mobile/summary")).status).toBe(404);
});

test.skipIf(!posix)("the tunnel: closed to phones until you let them in, then only with a token, and never for pairing", async () => {
  const { token, device } = await newPhone("Travelling phone");
  await atMac("/api/tunnel/start", {});
  expect(await until(async () => (await atMac("/api/tunnel")).body.state === "on")).toBe(true);
  const via = readFileSync(join(bin, "args"), "utf8").match(/--url (http:\/\/127\.0\.0\.1:\d+)/)![1];
  const HOST = "quiet-fox-test.trycloudflare.com";
  const edge = { Host: HOST, "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https" };
  const through = (path: string, headers = {}, body?: unknown) => call(path, { ...edge, ...headers }, body, via);

  // As it is today: /mcp and nothing else, also for a paired phone.
  for (const path of ["/", "/api/state", "/mobile/hello"]) for (const h of [{}, bearer(token)]) expect([path, (await through(path, h)).status]).toEqual([path, 404]);
  expect((await atMac("/api/mobile")).body.addresses.some((a: any) => a.kind === "tunnel")).toBe(false);

  const on = (await atMac("/api/mobile/tunnel", { on: true })).body;
  expect(on.tunnel).toBe(true);
  expect(on.addresses.at(-1)).toEqual({ url: `https://${HOST}`, kind: "tunnel" });
  // The internet still sees /mcp only: no hello, no pairing, even with an open code.
  const code = await newCode();
  for (const path of ["/", "/api/state", "/mobile/hello", "/ws"]) expect([path, (await through(path)).status]).toEqual([path, 404]);
  expect((await through("/mobile/pair", {}, { code })).status).toBe(404);
  expect((await through("/mobile/pair", bearer(token), { code })).status).toBe(404);
  expect((await atMac("/api/mobile")).body.pairing.code).toBe(code);
  await atMac("/api/mobile/pair/cancel", {});
  expect((await through("/api/state", bearer("hmp_nope"))).status).toBe(401);
  expect((await through("/mcp", bearer(token), {})).status).toBe(401); // a phone's token isn't a sender's
  // A paired phone gets the page, the API and the live feed, with the same limits as at home.
  expect((await through("/", cookie(token))).status).toBe(200);
  expect((await through("/mobile/hello", bearer(token))).body.app).toBe("harmonia");
  expect((await through("/api/state", bearer(token))).body.device.id).toBe(device.id);
  expect((await through("/api/mobile", bearer(token))).status).toBe(403);
  const general = (await atMac("/api/state")).body.channels[0].id;
  const tidy = (h: object) => through(`/api/channels/${general}/ask-tidy`, { ...cookie(token), ...h }, {}).then((r) => r.status);
  expect(await tidy({ Origin: `https://${HOST}` })).toBe(200);
  expect(await tidy({ Origin: "https://evil.example" })).toBe(403);
  const feed = socket(wsUrl(via), { ...edge, ...cookie(token), Origin: `https://${HOST}` });
  expect(await feed.opened).toBe(true);
  // The phones' own listener takes a proxy's requests too now, by the same rules.
  expect((await call("/api/state", { "x-forwarded-for": "203.0.113.9", ...bearer(token) })).status).toBe(200);
  expect((await call("/mobile/hello", { "x-forwarded-for": "203.0.113.9" })).status).toBe(401);

  // Off again: the phone's connection through the tunnel ends, one at home stays.
  const home = socket(wsUrl(), bearer(token));
  expect(await home.opened).toBe(true);
  await atMac("/api/mobile/tunnel", { on: false });
  expect(await feed.closed).toBe(1008);
  expect(home.ws.readyState).toBe(WebSocket.OPEN);
  home.ws.close();
  expect((await through("/api/state", bearer(token))).status).toBe(404);
  await atMac("/api/tunnel/stop", {});
}, 30_000);

test("the settings page's Save turns phone access on and off too, and a port has to be one", async () => {
  expect((await atMac("/api/settings", { mobilePort: "80" })).status).toBe(400);
  expect((await atMac("/api/settings", { mobilePort: "x" })).body.error).toContain("port");
  expect((await atMac("/api/settings", { mobileOn: false })).status).toBe(200);
  expect(await fetch(`${net}/mobile/hello`).then(() => "open", () => "closed")).toBe("closed");
  expect((await atMac("/api/settings", { mobileOn: true })).status).toBe(200);
  expect((await call("/mobile/hello")).status).toBe(200);
});

test("turned off, every phone is cut off and nothing listens; turned on again, they come back without pairing", async () => {
  const { token } = await newPhone();
  const feed = socket(wsUrl(), bearer(token));
  expect(await feed.opened).toBe(true);
  await newCode();
  const off = (await atMac("/api/mobile/on", { on: false })).body;
  expect(off).toMatchObject({ on: false, addresses: [], pairing: null });
  await feed.closed;
  expect(await fetch(`${net}/mobile/hello`).then(() => "open", () => "closed")).toBe("closed");
  await atMac("/api/mobile/on", { on: true });
  expect((await call("/api/state", bearer(token))).status).toBe(200);
  expect(existsSync(join(tmp, "data", "devices.json"))).toBe(true);
});
