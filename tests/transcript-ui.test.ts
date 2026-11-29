// The transcript page in a real browser (Chrome over its debugging protocol, no library), against the stub server and
// session files over 2 MB. Skipped where there is no Chrome.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  tmp = mkdtempSync(join(tmpdir(), "harmonia-txui-"));
  mkdirSync(join(tmp, "data"));
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  const p = port();
  debug = port();
  base = `http://127.0.0.1:${p}`;
  server = Bun.spawn([process.execPath, "server.ts"], { cwd: ROOT, stdout: "ignore", stderr: "ignore", env: { ...process.env, PORT: String(p), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", HARMONIA_DATA: join(tmp, "data"), HOME: join(tmp, "home"), USERPROFILE: join(tmp, "home") } });
  chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${debug}`, `--user-data-dir=${join(tmp, "profile")}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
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
  const ev = async (expression: string) => {
    const n = ++id;
    const r: any = await new Promise((res) => (pend.set(n, res), ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }))));
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  return { ev, close: () => ws.close() };
}

const text = (s: string) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: s }] } }) + "\n";

/** Starts a stub job and waits for its session file; `slow` keeps it running for about half a minute. */
async function startJob(slow: boolean) {
  const known = (await state()).jobs.length;
  await fetch(`${base}/api/channels/${(await state()).id}/messages`, { method: "POST", headers: headers(), body: JSON.stringify({ text: `Elliot, start a job please${slow ? "\nstub-slow" : ""}` }) });
  let job: any;
  for (let i = 0; i < 100 && !job; i++) (job = (await state()).jobs[known]), job || (await sleep(200));
  const dir = join(tmp, "data", "stub-claude-projects");
  for (let i = 0; i < 100; i++) {
    for (const slug of existsSync(dir) ? readdirSync(dir) : []) {
      const f = join(dir, slug, `${job.sessionId}.jsonl`);
      if (existsSync(f)) return { job, file: f, ch: (await state()).id as string };
    }
    await sleep(200);
  }
  throw new Error("no session file");
}

test.skipIf(!has)("a job that ends before the page has read its whole file still shows all of it", async () => {
  const { job, file, ch } = await startJob(false);
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(700);
  const big = Array.from({ length: 600 }, (_, i) => text(`big ${i} ${"x".repeat(10_000)}`)).join(""); // 6 MB: 6 requests, longer than the job runs
  appendFileSync(file, big);
  for (let i = 0; i < 100 && (await state()).jobs[job.id === "j1" ? 0 : 1]?.status === "running"; i++) await sleep(200);
  const seen = () => page.ev(`[...document.querySelectorAll('.tx-text')].filter((x) => x.textContent.includes('big ')).length + (document.querySelector('.tx-items').textContent.includes('done: nothing to change') ? 1000 : 0)`);
  let n = 0;
  for (let i = 0; i < 60 && n < 1600; i++) (n = await seen()), n < 1600 && (await sleep(250));
  expect(n).toBe(1600); // all 600 big lines, and the job's last words after them
  page.close();
}, 60_000);

test.skipIf(!has)("Load earlier at 1500+ entries keeps what it loaded while the job goes on", async () => {
  const { job, file, ch } = await startJob(true);
  appendFileSync(file, Array.from({ length: 3200 }, (_, i) => text(`row ${i} ${"y".repeat(700)}`)).join("")); // 2.3 MB, 3200 entries
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  let shown = 0;
  for (let i = 0; i < 40 && !shown; i++) (shown = await page.ev(`document.querySelectorAll('.tx-items > *').length`)), shown || (await sleep(250));
  expect(shown).toBeGreaterThan(1500);
  expect(await page.ev(`!document.querySelector('.tx-earlier').hidden`)).toBe(true);
  await page.ev(`document.querySelector('.tx-list').scrollTop = 0`); // the button is at the top: that's where a reader is
  await sleep(200);
  await page.ev(`document.querySelector('.tx-earlier').click()`);
  await sleep(500);
  const after = await page.ev(`document.querySelectorAll('.tx-items > *').length`);
  expect(after).toBeGreaterThan(shown);
  await sleep(4000); // the job writes on: polls draw new lines, and used to cut the oldest chunk, the one just loaded
  expect(await page.ev(`document.querySelectorAll('.tx-items > *').length`)).toBeGreaterThanOrEqual(after);
  expect(await page.ev(`document.querySelector('.tx-prompt') !== null`)).toBe(true);
  // Back at the bottom, following: the cap holds again, even though it loaded earlier once.
  await page.ev(`(() => { const l = document.querySelector('.tx-list'); l.scrollTop = l.scrollHeight; })()`);
  let n = 9999;
  for (let i = 0; i < 24 && n > 1500; i++) (n = await page.ev(`document.querySelectorAll('.tx-items > *').length`)), n > 1500 && (await sleep(250));
  expect(n).toBeLessThanOrEqual(1500);
  page.close();
}, 60_000);

test.skipIf(!has)("a job that isn't running is still watched: lines written after it was set going again show up", async () => {
  const { job, file, ch } = await startJob(false);
  for (let i = 0; i < 100 && (await state()).jobs.find((j: any) => j.id === job.id)?.status === "running"; i++) await sleep(200);
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(1500);
  expect(await page.ev(`document.querySelector('.tx-items').textContent.includes('resumed work')`)).toBe(false);
  appendFileSync(file, text("resumed work"));
  let seen = false;
  for (let i = 0; i < 40 && !seen; i++) (seen = await page.ev(`document.querySelector('.tx-items').textContent.includes('resumed work')`)), seen || (await sleep(250));
  expect(seen).toBe(true);
  page.close();
}, 60_000);
