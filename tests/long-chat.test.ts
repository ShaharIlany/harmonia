// A chat with thousands of messages, in a real browser (Chrome over its debugging protocol), against the stub server.
// Only its end is drawn; the rest has to behave as if it were there. Skipped where there is no Chrome.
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

/** A data folder with one made-up chat: long and short messages, job cards with reports, days, and a picture on disk. */
function seed(data: string) {
  const CH = "long-000001", COUNT = 2000;
  // Message 1781, a job card, is the first of its day: a minute after midnight, two days ago.
  const end = new Date().setUTCHours(0, 1, 0, 0) - 48 * 3600e3 + (COUNT - 1781) * 600e3;
  const jobs: any[] = [];
  const messages = Array.from({ length: COUNT }, (_, i) => {
    const m = { id: `m${i}`, ts: end - (COUNT - i) * 600e3, author: ["leo", "elliot", "user", "murphy"][i % 4], kind: "text", text: `Message ${i}. ${"Some words to read. ".repeat((i * 7) % 40)}`, meta: {} as any };
    if (i === 1880 || i === 1996) m.meta.files = [{ id: "0123456789ab", name: "tall.bmp", type: "image/bmp", size: 48054 }];
    if (i % 10 !== 1) return m;
    const id = `j${jobs.length + 1}`;
    jobs.push({ id, kind: "job", agentId: "elliot", sessionId: crypto.randomUUID(), title: `Job ${id}`, brief: "Do it.", status: "done", startedAt: m.ts, endedAt: m.ts + 60e3, cost: 0, allowed: [], report: "A long report. ".repeat(300) });
    return { ...m, kind: "job", text: "", meta: { jobId: id } };
  });
  mkdirSync(join(data, "messages"), { recursive: true });
  writeFileSync(join(data, "messages", `${CH}.json`), JSON.stringify(messages));
  writeFileSync(join(data, "channels.json"), JSON.stringify([{ id: CH, name: "long", cwd: tmp, createdAt: 1, lastSeen: { leo: COUNT, elliot: COUNT, murphy: COUNT }, allowedTools: [], jobs, nextJob: jobs.length + 1 }]));
  // A 40 × 400 picture (24-bit BMP, all black).
  const bmp = Buffer.alloc(54 + 120 * 400);
  bmp.write("BM");
  for (const [at, v] of [[2, bmp.length], [10, 54], [14, 40], [18, 40], [22, 400], [34, 120 * 400]]) bmp.writeUInt32LE(v, at);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  const dir = join(data, "attachments", CH, "0123456789ab");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "tall.bmp"), bmp);
}

beforeAll(async () => {
  if (!has) return;
  tmp = mkdtempSync(join(tmpdir(), "harmonia-long-"));
  seed(join(tmp, "data"));
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  const p = port();
  debug = port();
  base = `http://127.0.0.1:${p}`;
  server = Bun.spawn([process.execPath, "server.ts"], { cwd: ROOT, stdout: "ignore", stderr: "ignore", env: { ...process.env, PORT: String(p), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", HARMONIA_DATA: join(tmp, "data"), HOME: join(tmp, "home"), USERPROFILE: join(tmp, "home") } });
  chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--use-mock-keychain", "--password-store=basic", "--disable-gpu", `--remote-debugging-port=${debug}`, `--user-data-dir=${join(tmp, "profile")}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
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

test.skipIf(!has)("a 2,000-message chat draws its end only, and still scrolls, jumps, finds, selects and keeps its place", async () => {
  const t: any = await (await fetch(`http://127.0.0.1:${debug}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r as any));
  let id = 0;
  const pend = new Map<number, (v: any) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data));
    pend.get(d.id)?.(d);
  };
  const send = (method: string, params: any = {}) => new Promise<any>((res) => { const n = ++id; pend.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setTimezoneOverride", { timezoneId: "UTC" }); // the days in seed() are UTC's
  // The page's own socket, so the test can hand it a teammate's messages and job updates.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `{ const W = WebSocket; window.WebSocket = class extends W { constructor(...a) { super(...a); window.testSocket = this; } }; }` });
  await send("Page.navigate", { url: `${base}/` });
  await sleep(1000);
  const script = readFileSync(join(import.meta.dir, "fixtures", "long-chat.js"), "utf8");
  const r = await send("Runtime.evaluate", { expression: `(async () => {${script}\n})()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
  ws.close();
  const out = JSON.parse(r.result.result.value);
  expect(out.opened).toEqual({ loaded: 2000, drawn: 100, last: "m1999", atEnd: true });
  expect(out.update).toEqual({ replaced: 1, shown: true });
  expect(out.append).toEqual({ replaced: 0, order: true, grouped: true, card: true, atEnd: true });
  expect(out.up.moved).toBeLessThan(3);
  expect(out.up).toMatchObject({ more: true, picture: true });
  expect(out.awayFromEnd).toEqual({ moved: 0, added: true });
  expect(out.top).toEqual({ all: true, order: true, once: true, days: true });
  expect(out.selection).toEqual({ many: true, kept: true });
  expect(out.openCard).toEqual({ kept: true, folded: true });
  expect(out.trimmed.drawn).toBeLessThan(150);
  expect(out.trimmed).toMatchObject({ atEnd: true, last: true });
  expect(out.jobMessage).toEqual({ folded: true, full: true });
  expect(out.jump).toEqual({ absent: true, inView: true, flash: true });
  expect(out.loadsOnTheWay).toEqual({ undrawn: true, passing: true, home: true });
  expect(out.find).toEqual({ few: true, all: true, held: true, after: true, draft: "a draft" });
  expect(out.findKeys).toEqual({ caps: true, hebrew: true, others: false });
  expect(out.latePicture.picture).toBeLessThan(2);
  expect(out.latePicture.gone).toBeLessThan(2);
  expect(out.latePicture.loaded).toBe(true);
  expect(out.aboveEnd).toEqual({ many: true, trimmed: true, fromEnd: 60 });
  expect(out.dayLine).toEqual({ before: true, first: "m1781", after: true });
  expect(out.homeEnd).toEqual({ home: true, end: true, trimmed: true, typing: true });
  expect(Object.keys(out.inside)).toHaveLength(15);
  expect(Object.entries(out.inside).filter(([, moved]) => !((moved as number) < 2))).toEqual([]);
  expect(out.picture).toEqual({ loaded: true, atEnd: true });
}, 90_000);
