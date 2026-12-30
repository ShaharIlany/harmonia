// Esc in the message box closes the chat, in a real browser (Chrome over its debugging protocol), against the stub server.
// A closed chat must stop counting as read. Skipped where there is no Chrome.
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
let base = "";
let debug = 0;
let server: ReturnType<typeof Bun.spawn> | undefined;
let chrome: ReturnType<typeof Bun.spawn> | undefined;
const headers = () => ({ Origin: base, "content-type": "application/json" });

beforeAll(async () => {
  if (!has) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-standby-"));
  mkdirSync(join(tmp, "data"));
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  const p = port();
  debug = port();
  base = `http://127.0.0.1:${p}`;
  server = Bun.spawn([process.execPath, "server.ts"], { cwd: ROOT, stdout: "ignore", stderr: "ignore", env: { ...process.env, PORT: String(p), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", HARMONIA_DATA: join(tmp, "data"), HOME: join(tmp, "home"), USERPROFILE: join(tmp, "home") } });
  chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--use-mock-keychain", `--remote-debugging-port=${debug}`, `--user-data-dir=${join(tmp, "profile")}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${base}/`)).ok && (await fetch(`http://127.0.0.1:${debug}/json`)).ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("server or Chrome didn't come up");
}, 40_000);
afterAll(() => {
  server?.kill();
  chrome?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

async function open(url: string) {
  const t: any = await (await fetch(`http://127.0.0.1:${debug}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r as any));
  let id = 0;
  const pend = new Map<number, (v: any) => void>();
  const on = new Map<string, (params: any) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data));
    pend.get(d.id)?.(d);
    on.get(d.method)?.(d.params);
  };
  const send = (method: string, params: any) => new Promise<any>((res) => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expression: string) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url }); // only now: the page looks at its width once, as it starts
  return { ev, send, on, close: () => ws.close() };
}

const post = (ch: string, text: string) => fetch(`${base}/api/channels/${ch}/messages`, { method: "POST", headers: headers(), body: JSON.stringify({ text }) });

test.skipIf(!has)("Esc closes the chat: its new messages are unread, the draft stays, and a reload stays closed", async () => {
  const page = await open(`${base}/`);
  const until = async (expression: string) => {
    for (let i = 0; i < 160 && !(await page.ev(expression)); i++) await sleep(250);
    expect(await page.ev(expression), expression).toBeTruthy();
  };
  const esc = async () => {
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  };
  await until(`window.TeamApp?.S.current`);
  const ch = (await page.ev(`TeamApp.S.current`)) as string;
  // The setup page may open over the chat, late (a temp HOME has no Claude login): go back to the chat until it stays.
  for (let i = 0, ok = 0; i < 60 && ok < 8; i++) {
    if ((await page.ev(`TeamApp.S.view`)) === "channel") ok++;
    else (ok = 0, await page.ev(`TeamApp.openChannel(${JSON.stringify(ch)})`));
    await sleep(250);
  }
  await page.ev(`(() => { const i = document.getElementById('input'); i.value = 'half a thought'; i.focus(); })()`);
  // The panel docked beside the chat at this width isn't in the way, and is still there when the chat is reopened.
  const docked = `!document.getElementById('app').classList.contains('sessions-closed')`;
  const shown = `document.getElementById('sessions').getClientRects().length > 0`;
  expect(await page.ev(shown)).toBe(true);
  await esc();
  expect(await page.ev(`TeamApp.S.view`)).toBe("standby");
  expect(await page.ev(shown)).toBe(false);
  await page.ev(`TeamApp.openChannel(${JSON.stringify(ch)})`);
  expect(await page.ev(shown)).toBe(true);
  // From inside it, and when it lies over the chat in a narrower window, Esc closes the panel first.
  for (const [width, from] of [[1280, `#sessions button`], [900, `#input`]] as const) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.ev(`(() => { if (!(${docked})) document.getElementById('toggle-sessions').click(); document.querySelector('${from}').focus(); })()`);
    await esc();
    expect(await page.ev(`TeamApp.S.view`)).toBe("channel");
    expect(await page.ev(docked)).toBe(false);
  }
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.ev(`document.getElementById('input').focus()`);
  await esc();
  expect(await page.ev(`TeamApp.S.view`)).toBe("standby");

  await post(ch, "Elliot, are you there?");
  await until(`TeamApp.S.unread[${JSON.stringify(ch)}] > 0`);

  await page.ev(`location.reload()`);
  await sleep(500);
  // Opening a chat would have cleared the flag. The setup page may open over standby, as over a chat (no Claude login here).
  await until(`window.TeamApp?.S.current && TeamApp.S.view !== 'channel' && localStorage.getItem('harmonia:standby') === '1'`);
  await post(ch, "Elliot, and now?");
  await until(`TeamApp.S.unread[${JSON.stringify(ch)}] > 1`);
  await page.ev(`TeamApp.openChannel(${JSON.stringify(ch)})`);
  // Both messages and both replies, not only what arrived since the reload.
  await until(`document.querySelectorAll('#messages .msg.out').length === 2 && !TeamApp.S.unread[${JSON.stringify(ch)}]`);

  // Without a reload, the text in the box is still there.
  await page.ev(`(() => { const i = document.getElementById('input'); i.value = 'half a thought'; i.focus(); })()`);
  await esc();
  await page.ev(`TeamApp.openChannel(${JSON.stringify(ch)})`);
  expect(await page.ev(`document.getElementById('input').value`)).toBe("half a thought");
  page.close();
}, 90_000);

test.skipIf(!has)("the Heading out bar shows on every page while it's on, and the chat stays at its end when it comes and goes", async () => {
  const page = await open(`${base}/`);
  const until = async (expression: string) => {
    for (let i = 0; i < 160 && !(await page.ev(expression)); i++) await sleep(250);
    expect(await page.ev(expression), expression).toBeTruthy();
  };
  await until(`window.TeamApp?.S.current`);
  const ch = (await page.ev(`TeamApp.S.current`)) as string;
  const chat = `TeamApp.openChannel(${JSON.stringify(ch)})`;
  for (let i = 0, ok = 0; i < 60 && ok < 8; i++) {
    if ((await page.ev(`TeamApp.S.view`)) === "channel") ok++;
    else (ok = 0, await page.ev(chat));
    await sleep(250);
  }
  const m = `document.getElementById('messages')`;
  for (let i = 0; i < 4; i++) await post(ch, `Elliot, filler ${i} ${"words ".repeat(150)}`);
  await until(`${m}.scrollHeight > ${m}.clientHeight + 300 && !document.getElementById('typing').children.length`);
  await page.ev(`${m}.scrollTop = ${m}.scrollHeight`);
  const fromEnd = `${m}.scrollHeight - ${m}.scrollTop - ${m}.clientHeight`;
  const bar = `document.getElementById('out-bar').getClientRects().length > 0`;
  expect(await page.ev(bar)).toBe(false);

  await page.ev(`document.getElementById('out-btn').click()`);
  await until(bar);
  expect(await page.ev(fromEnd)).toBeLessThan(2);
  const pages: [string, string][] = [
    ["standby", `(document.activeElement.blur(), document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))`],
    ["setup", `document.getElementById('setup-link').click()`],
    ["usage", `document.getElementById('usage').click()`],
    ["slack", `document.getElementById('slack-status').click()`],
  ];
  for (const [view, go] of pages) {
    await page.ev(chat);
    await page.ev(go);
    await until(`TeamApp.S.view === '${view}'`);
    expect(await page.ev(bar), view).toBe(true);
  }
  await page.ev(chat);
  await page.ev(`${m}.scrollTop = ${m}.scrollHeight`);
  await page.ev(`TeamApp.api('/api/heading-out/resume', {})`);
  await until(`!(${bar})`);
  expect(await page.ev(fromEnd)).toBeLessThan(2);
  page.close();
}, 90_000);

/** The page with heading-out.js held back: `held` decides what becomes of the request for it. */
async function openHolding(held: (page: Awaited<ReturnType<typeof open>>, requestId: string) => void) {
  const page = await open("about:blank");
  page.on.set("Fetch.requestPaused", (e) => held(page, e.requestId));
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/heading-out.js*" }] });
  await page.send("Page.navigate", { url: `${base}/` });
  const until = async (expression: string) => {
    for (let i = 0; i < 60 && !(await page.ev(expression)); i++) await sleep(250);
    expect(await page.ev(expression), expression).toBeTruthy();
  };
  /** The chat is open, and a message sent from elsewhere shows up in it by itself. */
  const live = async (text: string) => {
    await until(`window.TeamApp?.S.current`);
    const ch = (await page.ev(`TeamApp.S.current`)) as string;
    for (let i = 0, ok = 0; i < 60 && ok < 8; i++) {
      if ((await page.ev(`TeamApp.S.view`)) === "channel") ok++;
      else (ok = 0, await page.ev(`TeamApp.openChannel(${JSON.stringify(ch)})`));
      await sleep(250);
    }
    await post(ch, text);
    await until(`document.getElementById('messages').textContent.includes(${JSON.stringify(text)})`);
  };
  return { page, until, live };
}
const headingOut = (path: string) => fetch(`${base}/api/heading-out${path}`, { method: "POST", headers: headers(), body: "{}" });
const barShown = `document.getElementById('out-bar')?.getClientRects().length > 0`; // there is no page yet at first

test.skipIf(!has)("the page starts and stays live when heading-out.js comes late, and the bar still shows", async () => {
  await headingOut("");
  const { page, until, live } = await openHolding((p, requestId) => void setTimeout(() => p.send("Fetch.continueRequest", { requestId }), 1500));
  await until(barShown);
  expect(await page.ev(`document.getElementById('input').placeholder`)).toContain("Heading out");
  await live("Elliot, a late start");
  await headingOut("/resume");
  await until(`!(${barShown})`);
  page.close();
}, 60_000);

test.skipIf(!has)("the page starts and stays live when heading-out.js never comes", async () => {
  const failed = await openHolding((p, requestId) => void p.send("Fetch.failRequest", { requestId, errorReason: "Failed" }));
  await failed.live("Elliot, without the file");
  failed.page.close();
  const waiting = await openHolding(() => {}); // no answer at all: the browser goes on waiting for it
  await waiting.live("Elliot, still without it");
  waiting.page.close();
}, 90_000);

test.skipIf(!has)("in a narrow window the chat list that opens on standby leaves the Heading out bar readable", async () => {
  await headingOut("");
  const page = await open(`${base}/`);
  await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
  for (let i = 0; i < 60 && !(await page.ev(`!!window.TeamApp?.S.current && ${barShown}`)); i++) await sleep(250);
  await page.ev(`(document.activeElement.blur(), document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))`);
  // The setup page may be over the chat (no Claude login here): Esc works from the chat.
  for (let i = 0; i < 20 && (await page.ev(`TeamApp.S.view`)) !== "standby"; i++) {
    await page.ev(`TeamApp.openChannel(TeamApp.S.current)`);
    await page.ev(`(document.activeElement.blur(), document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))`);
    await sleep(100);
  }
  expect(await page.ev(`TeamApp.S.view`)).toBe("standby");
  await sleep(400); // the list slides in
  expect(await page.ev(`document.getElementById('app').classList.contains('nav-open')`)).toBe(true);
  // What lies on top at both ends of the bar's words, and the list still fits in the window.
  const top = `(() => { const r = document.getElementById('out-text').getBoundingClientRect(); return [r.left + 2, r.right - 2].every((x) => document.elementFromPoint(x, r.top + r.height / 2)?.closest('#out-bar')); })()`;
  expect(await page.ev(top)).toBe(true);
  expect(await page.ev(`document.querySelector('.sidebar').getBoundingClientRect().bottom`)).toBe(800);
  await headingOut("/resume");
  page.close();
}, 60_000);
