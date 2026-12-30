// The message box in a real browser (Chrome over its debugging protocol), against the stub server: what you haven't
// sent stays with its chat, and Home and End move the caret. Skipped where there is no Chrome.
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
let tmp = "";
let server: ReturnType<typeof Bun.spawn> | undefined;
let chrome: ReturnType<typeof Bun.spawn> | undefined;
let ws: WebSocket;
let send: (method: string, params: object) => Promise<any>;
let ev: (expression: string) => Promise<any>;

beforeAll(async () => {
  if (!has) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-composer-"));
  mkdirSync(join(tmp, "data"));
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  const p = port();
  const debug = port();
  const base = `http://127.0.0.1:${p}`;
  server = Bun.spawn([process.execPath, "server.ts"], { cwd: ROOT, stdout: "ignore", stderr: "ignore", env: { ...process.env, PORT: String(p), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", HARMONIA_DATA: join(tmp, "data"), HOME: join(tmp, "home"), USERPROFILE: join(tmp, "home") } });
  chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--use-mock-keychain", `--remote-debugging-port=${debug}`, `--user-data-dir=${join(tmp, "profile")}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try {
      up = (await fetch(`${base}/`)).ok && (await fetch(`http://127.0.0.1:${debug}/json`)).ok;
    } catch {}
    if (!up) await sleep(250);
  }
  if (!up) throw new Error("server or Chrome didn't come up");
  await fetch(`${base}/api/channels`, { method: "POST", headers: { Origin: base, "content-type": "application/json" }, body: JSON.stringify({ name: "second" }) });
  const t: any = await (await fetch(`http://127.0.0.1:${debug}/json/new?${encodeURIComponent(base)}`, { method: "PUT" })).json();
  ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r as any));
  let id = 0;
  const pend = new Map<number, (v: any) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data));
    pend.get(d.id)?.(d);
  };
  send = (method, params) => new Promise((res) => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  for (let i = 0; i < 40 && !(await ev(`window.TeamApp?.S.current`)); i++) await sleep(250);
  // The setup page may open over the chat, late (a temp HOME has no Claude login): go back to the chat until it stays.
  for (let i = 0, ok = 0; i < 60 && ok < 8; i++) {
    if ((await ev(`TeamApp.S.view`)) === "channel") ok++;
    else (ok = 0, await ev(`TeamApp.openChannel(TeamApp.S.current)`));
    await sleep(250);
  }
}, 60_000);
afterAll(() => {
  ws?.close();
  server?.kill();
  chrome?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const open = (i: number) => ev(`TeamApp.openChannel(TeamApp.S.channels[${i}].id)`);
const type = (text: string) => ev(`(() => { const i = document.getElementById("input"); i.value = ${JSON.stringify(text)}; i.focus(); i.dispatchEvent(new Event("input")); })()`);
const box = () => ev(`document.getElementById("input").value`);
const send_ = () => ev(`document.getElementById("composer").requestSubmit()`);

test.skipIf(!has)("unsent text stays with its chat, and a message that fails to send returns to it", async () => {
  await open(0);
  await type("for the first");
  await open(1);
  expect(await box()).toBe("");
  await type("for the second");
  await open(0);
  expect(await box()).toBe("for the first");
  await open(1);
  expect(await box()).toBe("for the second");

  // A send that fails after you've moved on.
  await ev(`(() => { window.realFetch = fetch; window.fetch = (u, o) => String(u).endsWith("/messages") && o?.method === "POST" ? new Promise((_, no) => setTimeout(() => no(new Error("offline")), 300)) : realFetch(u, o); })()`);
  await send_();
  await open(0);
  await sleep(600);
  expect(await box()).toBe("for the first");
  await open(1);
  expect(await box()).toBe("for the second");
  await ev(`window.fetch = window.realFetch`);
}, 30_000);

test.skipIf(!has)("Home and End go to the ends of the line, or of the text with Ctrl, and Shift selects", async () => {
  await open(0);
  await type("one two\nthree four\nfive");
  const press = async (key: "Home" | "End", modifiers = 0) => {
    const k = { key, code: key, windowsVirtualKeyCode: key === "Home" ? 36 : 35, modifiers };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...k });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
    return ev(`(() => { const i = document.getElementById("input"); return [i.selectionStart, i.selectionEnd]; })()`);
  };
  const caret = (at: number) => ev(`document.getElementById("input").setSelectionRange(${at}, ${at})`);
  const CTRL = 2, SHIFT = 8;
  await caret(12);
  expect(await press("Home")).toEqual([8, 8]);
  expect(await press("End")).toEqual([18, 18]);
  await caret(12);
  expect(await press("Home", SHIFT)).toEqual([8, 12]);
  await caret(12);
  expect(await press("Home", CTRL)).toEqual([0, 0]);
  expect(await press("End", CTRL)).toEqual([23, 23]);
}, 30_000);
