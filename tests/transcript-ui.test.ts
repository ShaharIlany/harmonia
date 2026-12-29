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
  chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--use-mock-keychain", `--remote-debugging-port=${debug}`, `--user-data-dir=${join(tmp, "profile")}`, "about:blank"], { stdout: "ignore", stderr: "ignore", env: { ...process.env, TZ: "UTC" } }); // bun test runs in UTC: so does the page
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
  expect(shown).toBeGreaterThan(1000); // a 2 MB page is cut to the cap, by entries
  expect(shown).toBeLessThanOrEqual(1500);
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

/** A finished stub job; its session file is then the test's to rewrite. */
async function doneJob() {
  const j = await startJob(false);
  const status = async () => (await state()).jobs.find((x: any) => x.id === j.job.id)?.status;
  for (let i = 0; i < 100 && (await status()) === "running"; i++) await sleep(200);
  expect(await status()).toBe("done");
  return j;
}
const nodes = (page: { ev: (s: string) => Promise<any> }) => page.ev(`document.querySelectorAll('.tx-items > *').length`);

test.skipIf(!has)("Load earlier keeps the page small: it drops the newest chunks, and Back to the latest starts over", async () => {
  const { job, file, ch } = await doneJob();
  writeFileSync(file, Array.from({ length: 12_000 }, (_, i) => text(`row ${i} ${"y".repeat(700)}`)).join("")); // 8.7 MB: five pages
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  let first = 0;
  for (let i = 0; i < 40 && !first; i++) (first = await nodes(page)), first || (await sleep(250));
  expect(first).toBeGreaterThan(1000); // one page of 2 MB is cut to the cap, by entries, not thrown away
  expect(first).toBeLessThanOrEqual(1500);
  let most = 0;
  for (let k = 0; k < 4; k++) {
    await page.ev(`document.querySelector('.tx-list').scrollTop = 0`);
    await sleep(150);
    await page.ev(`document.querySelector('.tx-earlier').click()`);
    await sleep(500);
    most = Math.max(most, await nodes(page));
  }
  expect(most).toBeLessThanOrEqual(1500 + 300); // the cap, give or take a piece: not 3x
  expect(most).toBeGreaterThan(first);
  expect(await page.ev(`!document.querySelector('.tx-latest').hidden`)).toBe(true);
  await page.ev(`document.querySelector('.tx-latest').click()`);
  await sleep(800);
  expect(await nodes(page)).toBe(first);
  expect(await page.ev(`document.querySelector('.tx-latest').hidden`)).toBe(true);
  page.close();
}, 60_000);

test.skipIf(!has)("Back to the latest wins over answers still in flight, and stays in sight; the status is still watched while cut", async () => {
  const { job, file, ch } = await doneJob();
  writeFileSync(file, Array.from({ length: 12_000 }, (_, i) => text(`row ${i} ${"y".repeat(700)}`)).join(""));
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  let first = 0;
  for (let i = 0; i < 40 && !first; i++) (first = await nodes(page)), first || (await sleep(250));
  const head = () => page.ev(`document.querySelector('.tx-items').firstElementChild.textContent`);
  const top = await head();
  const cutOff = async (wait = 600) => {
    await page.ev(`document.querySelector('.tx-list').scrollTop = 0`);
    await sleep(150);
    await page.ev(`document.querySelector('.tx-earlier').click()`);
    await sleep(wait);
    expect(await page.ev(`!document.querySelector('.tx-latest').hidden`)).toBe(true);
  };
  await cutOff();
  expect(await page.ev(`getComputedStyle(document.querySelector('.tx-latest')).position`)).toBe("sticky");
  // Answers come late: a request from before the click must not draw anything.
  await page.ev(`window.__q = []; const f = window.fetch; window.fetch = (u, o) => { window.__q.push(String(u)); return f(u, o).then((r) => new Promise((ok) => setTimeout(() => ok(r), 1500))); }; document.dispatchEvent(new Event("visibilitychange"))`);
  await sleep(200);
  expect(await page.ev(`window.__q.some((u) => /after=\\d+/.test(u))`)).toBe(true); // cut: it still asks, for the status
  await page.ev(`document.querySelector('.tx-latest').click()`); // a poll is in flight
  await sleep(3500);
  expect(await nodes(page)).toBe(first);
  expect(await head()).toBe(top);
  // Load earlier, and Back to the latest while it loads.
  await cutOff(2200); // the answers are slow now
  await page.ev(`document.querySelector('.tx-earlier').click(); document.querySelector('.tx-latest').click();`);
  await sleep(3500);
  expect(await nodes(page)).toBe(first);
  expect(await head()).toBe(top);
  expect(await page.ev(`document.querySelector('.tx-items').lastElementChild.textContent.includes('row 11999')`)).toBe(true);
  page.close();
}, 90_000);

test.skipIf(!has)("a session file replaced by a shorter one clears the list instead of repeating it", async () => {
  const { job, file, ch } = await doneJob();
  writeFileSync(file, text("alpha ".repeat(400)) + text("alpha two"));
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(1200);
  expect(await page.ev(`document.querySelector('.tx-items').textContent.includes('alpha two')`)).toBe(true);
  writeFileSync(file, text("beta"));
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) (ok = await page.ev(`(() => { const t = document.querySelector('.tx-items').textContent; return t.includes('beta') && !t.includes('alpha'); })()`)), ok || (await sleep(250));
  expect(ok).toBe(true);
  page.close();
}, 30_000);

test.skipIf(!has)("an empty subagent file opens to a line saying so; output blocks take their direction per line", async () => {
  const { job, file, ch } = await doneJob();
  writeFileSync(join(file.slice(0, -".jsonl".length), "subagents", "agent-a1b2c3d4e5.jsonl"), "");
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(1200);
  expect(await page.ev(`(() => { const d = document.querySelector('.tx-tool[data-sub]'); d.open = true; return !!d; })()`)).toBe(true);
  let said = "";
  for (let i = 0; i < 20 && !said; i++) (said = await page.ev(`document.querySelector('.tx-nested .tx-empty:not([hidden])')?.textContent ?? ''`)), said || (await sleep(250));
  expect(said).toBe("No steps recorded.");
  expect(await page.ev(`(() => { const o = document.querySelector('.tx-out'); return o && getComputedStyle(o).unicodeBidi; })()`)).toBe("plaintext");
  page.close();
}, 30_000);

test.skipIf(!has)("every timed line shows its time, with a day line where the day changes, and Load earlier doesn't repeat it", async () => {
  const { job, file, ch } = await doneJob();
  // Local times, so midnight is the browser's midnight.
  const at = (day: number, h: number, m: number) => new Date(2026, 2, day, h, m).toISOString();
  const line = (s: string, timestamp?: string) => JSON.stringify({ type: "assistant", timestamp, message: { role: "assistant", content: [{ type: "text", text: s }] } }) + "\n";
  const call = JSON.stringify({ type: "assistant", timestamp: at(2, 23, 59), message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } }) + "\n";
  writeFileSync(file, line("before", at(2, 23, 58)) + call + line("after", at(3, 0, 1)) + line("untimed"));
  let page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(1200);
  const shape = () => page.ev(`[...document.querySelectorAll('.tx-items > *')].flatMap((x) => [...(x.querySelector(':scope > .day') ? ['day'] : []), x.querySelector('.tx-time')?.textContent ?? '-'])`);
  expect(await shape()).toEqual(["day", "23:58", "23:59", "day", "00:01", "-"]);
  expect(await page.ev(`document.querySelector('.tx-time').title`)).toContain("2026");
  appendFileSync(file, line("later", at(3, 0, 2)) + line("next day", at(4, 9, 0)));
  for (let i = 0; i < 40 && (await shape()).length < 9; i++) await sleep(250); // a finished job is polled slowly
  expect((await shape()).slice(6)).toEqual(["00:02", "day", "09:00"]);
  page.close();
  // Five pages of one day: one day line, at the top, however much is loaded above.
  writeFileSync(file, Array.from({ length: 12_000 }, (_, i) => line(`row ${i} ${"y".repeat(700)}`, at(2, 12, 0))).join(""));
  page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(1500);
  const lines = () => page.ev(`[document.querySelectorAll('.tx-items .day').length, document.querySelector('.tx-items > *').firstElementChild.className]`);
  expect(await lines()).toEqual([1, "day"]);
  await page.ev(`document.querySelector('.tx-list').scrollTop = 0`);
  await sleep(150);
  await page.ev(`document.querySelector('.tx-earlier').click()`);
  await sleep(700);
  expect(await lines()).toEqual([1, "day"]);
  page.close();
}, 60_000);

// Day lines past midnight. The page's clock is moved on, not waited for.
const dayOf = (day: number, h: number, m: number, s = 0) => new Date(2026, 2, day, h, m, s).toISOString();
const said = (s: string, timestamp: string) => JSON.stringify({ type: "assistant", timestamp, message: { role: "assistant", content: [{ type: "text", text: s }] } }) + "\n";
const used = (id: string, name: string, input: object, timestamp: string) => JSON.stringify({ type: "assistant", timestamp, message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } }) + "\n";
const came = (id: string, timestamp: string) => JSON.stringify({ type: "user", timestamp, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } }) + "\n";
/** A list's lines in order: a day line by its name, an entry by its time, and "" for an empty box left behind. */
const linesOf = (list: string) => `[...document.querySelector('${list}').children].flatMap((x) => { const d = x.querySelector(':scope > .day'), t = x.querySelector('.tx-time'); return [...(d ? [d.textContent] : []), t?.textContent ?? '']; })`;

test.skipIf(!has)("a page left open past midnight renames its day lines, with or without a new step", async () => {
  const { job, file, ch } = await doneJob();
  const now = new Date();
  const at = (day: number, m: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, 0, m).toISOString();
  writeFileSync(file, said("one", at(0, 0)));
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(1200);
  expect(await page.ev(linesOf(".tx-items"))).toEqual(["Today", "00:00"]);
  await page.ev(`(() => { const D = Date, day = 864e5; window.Date = class extends D { constructor(...a) { super(...(a.length ? a : [D.now() + day])); } }; })()`);
  await sleep(1500);
  expect(await page.ev(linesOf(".tx-items"))).toEqual(["Yesterday", "00:00"]);
  appendFileSync(file, said("two", at(1, 1)));
  for (let i = 0; i < 40 && (await page.ev(linesOf(".tx-items"))).length < 4; i++) await sleep(250);
  expect(await page.ev(linesOf(".tx-items"))).toEqual(["Yesterday", "00:00", "Today", "00:01"]);
  page.close();
}, 30_000);

test.skipIf(!has)("a subagent's steps get a day line when they are on a later day than their call", async () => {
  const { job, file, ch } = await doneJob();
  const steps = join(file.slice(0, -".jsonl".length), "subagents", "agent-a1b2c3d4e5.jsonl");
  writeFileSync(file, used("toolu_sub", "Agent", { description: "look" }, dayOf(2, 23, 59, 59)) + came("toolu_sub", dayOf(3, 0, 2)));
  const inside = async (day: number) => {
    writeFileSync(steps, said("first", dayOf(day, 0, 0)) + said("second", dayOf(day, 0, 1)));
    const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
    await sleep(1200);
    await page.ev(`document.querySelector('.tx-tool[data-sub]').open = true`);
    await sleep(1200);
    const got = await page.ev(linesOf(".tx-nested .tx-items"));
    page.close();
    return got;
  };
  expect(await inside(3)).toEqual(["Tuesday, March 3", "00:00", "00:01"]);
  expect(await inside(2)).toEqual(["00:00", "00:01"]); // the call's own day: its line above says it
}, 30_000);

test.skipIf(!has)("a result that moves up into its call leaves no day line behind", async () => {
  const { job, file, ch } = await doneJob();
  // Over 2 MB, and the first page begins at the result: the call, a long line, is in the one before.
  writeFileSync(file, used("t1", "Bash", { command: "x".repeat(200_000) }, dayOf(2, 23, 59)) + came("t1", dayOf(3, 0, 1)) + said("y".repeat(19_000), dayOf(3, 0, 2)).repeat(100));
  const page = await open(`${base}/transcript.html?ch=${ch}&job=${job.id}`);
  await sleep(1500);
  expect((await page.ev(linesOf(".tx-items"))).slice(0, 3)).toEqual(["Tuesday, March 3", "00:01", "00:02"]);
  await page.ev(`document.querySelector('.tx-earlier').click()`);
  await sleep(1000);
  expect((await page.ev(linesOf(".tx-items"))).slice(0, 4)).toEqual(["Monday, March 2", "23:59", "Tuesday, March 3", "00:02"]);
  page.close();
}, 30_000);
