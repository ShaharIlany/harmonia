// The page at a phone's size, in a real browser (Chrome over its debugging protocol), against the stub server: it opens
// on the channel list without marking anything read, a channel you haven't opened shows its whole conversation, and a
// lost connection comes back with what was missed and leaves you where you were. Skipped where there is no Chrome.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const has = existsSync(CHROME);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const port = () => {
  const s = Bun.serve({ port: 0, fetch: () => new Response("") });
  const p = s.port!;
  s.stop(true);
  return p;
};
let tmp = "", base = "", at = 0, debug = 0;
let server: ReturnType<typeof Bun.spawn> | undefined;
let chrome: ReturnType<typeof Bun.spawn> | undefined;
let ev: (expression: string) => Promise<any>;
const headers = () => ({ Origin: base, "content-type": "application/json" });
const post = async (path: string, body: object) => (await fetch(base + path, { method: "POST", headers: headers(), body: JSON.stringify(body) })).json() as Promise<any>;
const serve = () =>
  (server = Bun.spawn([process.execPath, "server.ts"], { cwd: ROOT, stdout: "ignore", stderr: "ignore", env: { ...process.env, PORT: String(at), HARMONIA_DATA: join(tmp, "data"), HOME: join(tmp, "home"), USERPROFILE: join(tmp, "home"), CLAUDE_CONFIG_DIR: join(tmp, "home", ".claude") } }));
/** Waits for something to be true on the page. */
async function until(expression: string, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ev(expression)) return;
  throw new Error(`never true: ${expression}`);
}
const shown = `document.querySelectorAll("#messages .msg:not(.sys)").length`;

beforeAll(async () => {
  if (!has) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-phone-"));
  mkdirSync(join(tmp, "data"));
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  at = port();
  debug = port();
  base = `http://127.0.0.1:${at}`;
  serve();
  chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--no-proxy-server", `--remote-debugging-port=${debug}`, `--user-data-dir=${join(tmp, "profile")}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/`)).ok && (await fetch(`http://127.0.0.1:${debug}/json`)).ok) break;
    } catch {}
    if (i > 80) throw new Error("server or Chrome didn't come up");
    await sleep(250);
  }
  const t: any = await (await fetch(`http://127.0.0.1:${debug}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r as any));
  let id = 0;
  const waiting = new Map<number, (v: any) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data));
    waiting.get(d.id)?.(d);
  };
  const send = (method: string, params: object) => new Promise<any>((r) => (waiting.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await send("Page.enable", {});
  // As inside the iOS app: the setup page then doesn't open by itself (a temp HOME has no Claude login).
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.HarmoniaNative = { platform: "ios", version: "test" }` });
  await send("Page.navigate", { url: `${base}/` });
}, 40_000);
afterAll(() => {
  server?.kill();
  chrome?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test.skipIf(!has)("a phone opens on its list, and a channel you haven't opened shows its whole conversation", async () => {
  await until(`window.TeamApp?.S.view === "list"`);
  const { id } = await post("/api/channels", { name: "phone-test" });
  await post(`/api/channels/${id}/messages`, { text: "@Murphy one" });
  await until(`TeamApp.S.unread[${JSON.stringify(id)}] === 1`);
  expect(await ev(`TeamApp.S.view`)).toBe("list");
  await ev(`document.querySelector('[data-ch="${id}"]').click()`);
  await until(`${shown} === 2`); // yours and the answer, though only the answer's event had come with the list in front
  expect(await ev(`[TeamApp.S.view, TeamApp.S.unread["${id}"], document.title].join()`)).toBe("channel,0,Harmonia");
  await ev(`document.getElementById("menu").click()`);
  await until(`TeamApp.S.view === "list"`);
}, 60_000);

test.skipIf(!has)("a lost connection says so, and comes back with what was missed and what you were typing", async () => {
  const id = await ev(`TeamApp.S.channels.find((c) => c.name === "phone-test").id`);
  await ev(`TeamApp.openChannel("${id}")`);
  await until(`${shown} === 2`);
  await ev(`document.getElementById("input").value = "half a thought"`);
  server!.kill();
  await server!.exited;
  await until(`!document.getElementById("offline").hidden`);
  expect(await ev(`document.getElementById("offline").textContent`)).toContain("Can't reach your Mac");
  // Something is written while the page can't see it.
  const file = join(tmp, "data", "messages", `${id}.json`);
  const list = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify([...list, { id: "missed", ts: Date.now(), author: "murphy", text: "You missed this." }]));
  serve();
  await until(`document.getElementById("offline").hidden`);
  await until(`${shown} === 3`);
  expect(await ev(`[TeamApp.S.view, TeamApp.S.current, document.getElementById("input").value].join()`)).toBe(`channel,${id},half a thought`);
}, 60_000);
