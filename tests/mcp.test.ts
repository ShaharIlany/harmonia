// The MCP endpoint (mcp.ts) on the real server in stub mode: a sender's token gets in and posts as the sender, and
// anything else gets 401.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
let tmp = "";
let server: ReturnType<typeof Bun.spawn> | undefined;
let base = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = () => ({ Origin: base, "content-type": "application/json" });
// A 1×1 PNG.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "harmonia-mcp-"));
  mkdirSync(join(tmp, "data"));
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
    env: { ...process.env, PORT: String(port), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", HARMONIA_DATA: join(tmp, "data"), USERPROFILE: join(tmp, "home"), HOME: join(tmp, "home") },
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
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

let id = 0;
/** One JSON-RPC call to /mcp; the raw response, and its JSON. */
async function mcp(token: string | undefined, method: string, params: object = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token !== undefined && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  return { res, body: (await res.json()) as any };
}
const call = async (token: string, name: string, args: object) => (await mcp(token, "tools/call", { name, arguments: args })).body.result;
const addSender = async (body: object) => (await fetch(`${base}/api/senders`, { method: "POST", headers: page(), body: JSON.stringify(body) })).json() as Promise<any>;
const channelsNow = async () => ((await (await fetch(`${base}/api/state`, { headers: page() })).json()) as any).channels as any[];

test("no token, a wrong one, or another scheme gets 401", async () => {
  expect((await mcp(undefined, "tools/list")).res.status).toBe(401);
  expect((await mcp("hmn_nope", "tools/list")).res.status).toBe(401);
  const basic = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Basic eDp5", "content-type": "application/json" }, body: "{}" });
  expect(basic.status).toBe(401);
  expect(basic.headers.get("www-authenticate")).toContain("Bearer");
  expect((await fetch(`${base}/mcp`)).status).toBe(401);
});

test("a sender's token lists the five tools, and its message posts as the sender and wakes the teammate", async () => {
  const made = await addSender({ name: "Claude Duet", logo: PNG });
  expect(made.token).toMatch(/^hmn_/);
  expect(made.sender.tokenHash).toBeUndefined();
  const token = made.token;

  const init = await mcp(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  expect(init.res.status).toBe(200);
  expect(init.body.result.serverInfo.name).toBe("harmonia");

  const tools = (await mcp(token, "tools/list")).body.result.tools.map((t: any) => t.name).sort();
  expect(tools).toEqual(["archive_channel", "create_channel", "list_channels", "read_channel", "send_message"]);

  expect((await fetch(`${base}/mcp`, { headers: { accept: "text/event-stream", authorization: `Bearer ${token}` } })).status).toBe(405);

  const list = JSON.parse((await call(token, "list_channels", {})).content[0].text);
  expect(list.map((c: any) => c.name)).toContain("#general");

  const sent = await call(token, "send_message", { channel: "general", text: "@Elliot hello from Duet" });
  expect(sent.isError).toBeUndefined();
  const general = (await channelsNow()).find((c) => c.name === "general");
  let all: any[] = [];
  for (let i = 0; i < 60 && !all.some((m) => m.author === "elliot"); i++) {
    all = (await (await fetch(`${base}/api/channels/${general.id}/messages`, { headers: page() })).json()) as any[];
    if (!all.some((m) => m.author === "elliot")) await sleep(300);
  }
  const mine = all.find((m) => m.text === "@Elliot hello from Duet");
  expect(mine.author).toBe("user");
  expect(mine.meta.sender).toEqual({ id: made.sender.id, name: "Claude Duet" });
  expect(all.some((m) => m.author === "elliot")).toBe(true);

  const read = (await call(token, "read_channel", { channel: general.id, limit: 5 })).content[0].text;
  expect(read).toContain("Claude Duet (an app posting for Alex): @Elliot hello from Duet");

  const logo = await fetch(`${base}/api/senders/${made.sender.id}/logo`);
  expect(logo.headers.get("content-type")).toBe("image/png");
}, 30_000);

test("create_channel and archive_channel, and nothing posts in an archived channel", async () => {
  const { token } = await addSender({ name: "Archiver" });
  const hebrew = await call(token, "create_channel", { name: "תיקון" });
  expect(hebrew.isError).toBe(true);
  expect(hebrew.content[0].text).toContain("English");
  expect((await channelsNow()).some((c) => c.name === "תיקון")).toBe(false);
  expect((await call(token, "create_channel", { name: "From MCP" })).content[0].text).toContain("#from-mcp");
  expect((await channelsNow()).some((c) => c.name === "from-mcp")).toBe(true);
  expect((await call(token, "archive_channel", { channel: "#from-mcp" })).isError).toBeUndefined();
  expect((await channelsNow()).find((c) => c.name === "from-mcp").status).toBe("archived");
  expect((await call(token, "send_message", { channel: "from-mcp", text: "hi" })).isError).toBe(true);
  expect((await call(token, "read_channel", { channel: "nowhere" })).isError).toBe(true);
});

test("a channel made through MCP works only in a folder Harmonia already uses", async () => {
  const { token } = await addSender({ name: "Folders" });
  const home = await call(token, "create_channel", { name: "home", folder: tmp });
  expect(home.isError).toBe(true);
  expect(home.content[0].text).toContain("default folder");
  expect((await call(token, "create_channel", { name: "root", folder: "/" })).isError).toBe(true);
  expect((await channelsNow()).some((c) => c.name === "home" || c.name === "root")).toBe(false);
  const general = (await channelsNow()).find((c) => c.name === "general");
  const listed = JSON.parse((await call(token, "list_channels", {})).content[0].text);
  expect(listed.find((c: any) => c.name === "#general").folder).toBe(general.cwd);
  const same = await call(token, "create_channel", { name: "same folder", folder: `${general.cwd}/.` });
  expect(same.isError).toBeUndefined();
  expect((await channelsNow()).find((c) => c.name === "same-folder").cwd).toBe(general.cwd);
});

test("DMs with teammates are out of every tool's reach", async () => {
  const dm = (await (await fetch(`${base}/api/dms/elliot`, { method: "POST", headers: page(), body: "{}" })).json()) as any;
  expect(dm.dm).toBe("elliot");
  const { token } = await addSender({ name: "No DMs" });
  const listed = JSON.parse((await call(token, "list_channels", { include_archived: true })).content[0].text);
  expect(listed.some((c: any) => c.id === dm.id)).toBe(false);
  for (const ref of [dm.id, dm.name]) {
    expect((await call(token, "read_channel", { channel: ref })).isError).toBe(true);
    expect((await call(token, "send_message", { channel: ref, text: "hi" })).isError).toBe(true);
    expect((await call(token, "archive_channel", { channel: ref })).isError).toBe(true);
  }
  const msgs = (await (await fetch(`${base}/api/channels/${dm.id}/messages`, { headers: page() })).json()) as any[];
  expect(msgs.some((m) => m.text === "hi")).toBe(false);
});

test("a new token locks the old one out, and a deleted sender's token stops working", async () => {
  const made = await addSender({ name: "Rotated" });
  const again = await (await fetch(`${base}/api/senders/${made.sender.id}/token`, { method: "POST", headers: page(), body: "{}" })).json() as any;
  expect((await mcp(made.token, "tools/list")).res.status).toBe(401);
  expect((await mcp(again.token, "tools/list")).res.status).toBe(200);
  await fetch(`${base}/api/senders/${made.sender.id}/delete`, { method: "POST", headers: page(), body: "{}" });
  expect((await mcp(again.token, "tools/list")).res.status).toBe(401);
});

test("through a tunnel, only /mcp answers", async () => {
  const tunnel = { "x-forwarded-for": "203.0.113.9", Origin: base, "content-type": "application/json" };
  expect((await fetch(`${base}/api/state`, { headers: tunnel })).status).toBe(403);
  expect((await fetch(`${base}/api/senders`, { method: "POST", headers: tunnel, body: JSON.stringify({ name: "x" }) })).status).toBe(403);
  expect((await fetch(`${base}/`, { headers: { "cf-connecting-ip": "203.0.113.9" } })).status).toBe(403);
  // The live feed of every channel: a forged Origin doesn't get it through a tunnel either.
  const ws = { ...tunnel, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" };
  expect((await fetch(`${base}/ws`, { headers: ws })).status).toBe(403);
  expect((await fetch(`${base}/ws`, { headers: { ...ws, "x-forwarded-for": "", "cf-connecting-ip": "203.0.113.9" } })).status).toBe(403);
  const { token } = await addSender({ name: "Tunnelled" });
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "x-forwarded-for": "203.0.113.9", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(res.status).toBe(200);
});

test("senders are made only from the page, with a name and a picture that isn't SVG", async () => {
  const outside = await fetch(`${base}/api/senders`, { method: "POST", headers: { Origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ name: "x" }) });
  expect(outside.status).toBe(403);
  expect((await addSender({ name: "" })).error).toBeTruthy();
  expect((await addSender({ name: "Svg", logo: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" })).error).toContain("PNG");
  const raw = readFileSync(join(tmp, "data", "senders.json"), "utf8");
  expect(raw).not.toContain("hmn_"); // only hashes are kept
});
