// The chat's scroll while a job runs, in a real browser (Chrome over its debugging protocol), against the stub server.
// A running job's card is redrawn every few seconds; the thread must not move when that happens. Skipped where there is no Chrome.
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
const state = async () => ((await (await fetch(`${base}/api/state`, { headers: headers() })).json()) as any).channels[0];

beforeAll(async () => {
  if (!has) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-scroll-"));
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
  const t: any = await (await fetch(`http://127.0.0.1:${debug}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r as any));
  let id = 0;
  const pend = new Map<number, (v: any) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data));
    pend.get(d.id)?.(d);
  };
  const send = (method: string, params: any) => new Promise<any>((res) => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expression: string) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 700, deviceScaleFactor: 1, mobile: false });
  return { ev, send, close: () => ws.close() };
}

const post = (ch: string, text: string) => fetch(`${base}/api/channels/${ch}/messages`, { method: "POST", headers: headers(), body: JSON.stringify({ text }) });

test.skipIf(!has)("the thread stays at the end when the typing bar opens and closes under it, and stays put if you scrolled up", async () => {
  const page = await open(`${base}/`);
  for (let i = 0; i < 40 && !(await page.ev(`window.TeamApp?.S.current`)); i++) await sleep(250);
  const ch = (await page.ev(`TeamApp.S.current`)) as string;
  // The setup page may open over the chat, late (a temp HOME has no Claude login): go back to the chat until it stays.
  for (let i = 0, ok = 0; i < 60 && ok < 8; i++) {
    if ((await page.ev(`TeamApp.S.view`)) === "channel") ok++;
    else (ok = 0, await page.ev(`TeamApp.openChannel(${JSON.stringify(ch)})`));
    await sleep(250);
  }
  for (let i = 0; i < 6; i++) await post(ch, `Elliot, filler ${i} ${"words ".repeat(60)}`);
  const m = `document.getElementById('messages')`;
  const typing = () => page.ev(`document.getElementById('typing').children.length`);
  for (let i = 0; i < 240 && ((await typing()) || !(await page.ev(`${m}.scrollHeight > ${m}.clientHeight + 300`))); i++) await sleep(250); // replies are in
  await sleep(500);

  // "Elliot is typing" takes a row off the thread's height, and gives it back when he is done.
  const run = async (probe: string, place: string) => {
    const seen = new Set<number>();
    for (let i = 0; i < 400 && (await typing()); i++) await sleep(100); // nobody is typing yet
    await post(ch, "Elliot, one more\nstub-slow");
    for (let i = 0; i < 400 && !(await typing()); i++) await sleep(50);
    for (let i = 0; i < 40 && !(await page.ev(`${m}.scrollHeight > ${m}.clientHeight + 300`)); i++) await sleep(250);
    await page.ev(place); // your own message already scrolled the thread: place the view once the typing bar is up
    await sleep(200);
    let rows = 0;
    for (let i = 0; i < 800 && (rows === 0 || (await typing())); i++) {
      rows = Math.max(rows, await typing());
      seen.add(Math.round(await page.ev(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(${probe}))))`))); // after a whole frame: what you'd see
      await sleep(50);
    }
    expect(rows).toBeGreaterThan(0);
    return seen;
  };
  const atEnd = await run(`${m}.scrollHeight - ${m}.scrollTop - ${m}.clientHeight`, `${m}.scrollTop = ${m}.scrollHeight`);
  expect(Math.max(...atEnd)).toBeLessThan(2);

  await sleep(500);
  const up = await run(`${m}.scrollTop`, `${m}.scrollTop = 100`);
  expect([...up]).toEqual([100]);
  page.close();
}, 90_000);

test.skipIf(!has)("a running job's card is redrawn without the thread moving", async () => {
  const page = await open(`${base}/`);
  for (let i = 0; i < 40 && !(await page.ev(`window.TeamApp?.S.current`)); i++) await sleep(250);
  const ch = (await page.ev(`TeamApp.S.current`)) as string;
  for (let i = 0, ok = 0; i < 60 && ok < 8; i++) {
    if ((await page.ev(`TeamApp.S.view`)) === "channel") ok++;
    else (ok = 0, await page.ev(`TeamApp.openChannel(${JSON.stringify(ch)})`));
    await sleep(250);
  }
  const m = `document.getElementById('messages')`;
  for (let i = 0; i < 6; i++) await post(ch, `Elliot, filler ${i} ${"words ".repeat(60)}`);
  await post(ch, "Elliot, start a job please");
  for (let i = 0; i < 240 && !(await page.ev(`!!document.querySelector('.job[data-job]') && ${m}.scrollHeight > ${m}.clientHeight + 300`)); i++) await sleep(250);
  for (let i = 0; i < 240 && (await page.ev(`!document.querySelector('.job.job-ok, .job.job-done')`)); i++) await sleep(250); // the stub job ends
  await sleep(1500);
  // Make it a long run on screen: the card is redrawn every 5 s with a new activity line, as a real job's is, with the pointer resting on it.
  await page.ev(`(() => { let n = 0; setInterval(() => { const j = TeamApp.S.channels.find((c) => c.id === TeamApp.S.current).jobs.at(-1); Object.assign(j, { status: "running", endedAt: undefined, report: "", activity: "Bash: " + "x".repeat(10 + (n++ % 30)) }); }, 100); })()`);
  await page.ev(`${m}.scrollTop = ${m}.scrollHeight`);
  await sleep(300);
  const at: any = await page.ev(`(() => { const r = document.querySelector('.job').getBoundingClientRect(); return { x: r.x + 100, y: r.y + 20 }; })()`);
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y }); // as in the recording, the pointer rests on the card
  const seen = new Set<number>();
  for (let t = 0; t < 14_000; t += 50) {
    seen.add(Math.round(await page.ev(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(${m}.scrollHeight - ${m}.scrollTop - ${m}.clientHeight))))`)));
    await sleep(50);
  }
  expect(await page.ev(`!!document.querySelector('.job .job-act')`)).toBe(true);
  expect(Math.max(...seen)).toBeLessThan(2);
  page.close();
}, 120_000);
