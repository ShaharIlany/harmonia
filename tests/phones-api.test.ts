// What a paired phone's widgets and pushes are made of (phone-api.ts, and the parts of phones.ts that need a clock or a
// made-up network), on the phones' real listener with a made-up channel list. No test here talks to Apple.
//
// The answers are kept in tests/fixtures/mobile-*.json, which the Swift tests decode too (swift/HarmoniaKit). After a
// change to an answer that's meant to be: UPDATE_FIXTURES=1 bun test tests/phones-api.test.ts, and tell the app.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApnsResult } from "../apns";
import { ChatClock, PhonePushes, badge, phoneApi, unread } from "../phone-api";
import { Door, LIMITS } from "../phone-door";
import { Phones, localName, networkAddresses, onLocalNetwork, type Device, type PhonesDeps } from "../phones";
import { channels, messages, type Channel, type Job, type Message } from "../store";
import type { SessionView } from "../team";

const NOW = 1766710000000;
const MIN = 60_000;
const tmp = mkdtempSync(join(tmpdir(), "harmonia-phones-api-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => unknown, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await ok()) return true;
  return false;
}

let time = NOW;
let port = 0;
let sessions: SessionView[] = [];
let clock: ChatClock;
let settings = { on: true, port: 0, tunnel: false };
let phones: Phones;
let made: Phones[] = [];
const base = () => `http://127.0.0.1:${port}`;

function newPhones(o: Partial<PhonesDeps> = {}) {
  const p: Phones = new Phones({
    handle: async (req, _server, caller) => {
      if (caller.kind !== "device") return;
      const r = phoneApi(caller.device, req.method, new URL(req.url), req.method === "POST" ? await req.json() : {}, { phones: p, sessions: () => sessions, clock, apns: () => false, now: () => time });
      return r ? Response.json(r.data, { status: r.status ?? 200 }) : new Response("", { status: 404 });
    },
    websocket: { message: () => {} },
    settings: () => settings,
    user: "Alex",
    version: () => "2.3.1",
    name: () => "Alex’s MacBook",
    file: join(tmp, `${crypto.randomUUID()}.json`),
    now: () => time,
    addresses: (n) => [{ url: `http://192.168.1.20:${n}`, kind: "lan" }],
    dnsSd: "",
    ...o,
  });
  made.push(p);
  return p;
}
const pair = async (name = "Alex’s iPhone") => {
  expect(phones.startPairing()).toBeUndefined();
  const r = await fetch(`${base()}/mobile/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: phones.view().pairing!.code, name, platform: "ios", model: "iPhone18,1" }) });
  const body = (await r.json()) as any;
  return { body, d: phones.find(body.device.id)!, headers: { authorization: `Bearer ${body.token}` } };
};
const post = async (headers: object, path: string, body: unknown) => {
  const r = await fetch(`${base()}/api/mobile/${path}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};

function channel(id: string, name: string, o: Partial<Channel> = {}, list: Partial<Message>[] = []) {
  const c = { id, name, cwd: "/work", createdAt: NOW - 100 * MIN, lastSeen: {}, allowedTools: [], jobs: [], nextJob: 1, ...o } as Channel;
  channels.set(id, c);
  messages.set(id, list.map((m, i) => ({ id: `${id}-m${i + 1}`, ts: NOW, text: "", author: "user", ...m }) as Message));
  return c;
}
const job = (id: string, o: Partial<Job>) => ({ id, kind: "job", agentId: "leo", sessionId: "s", title: "Fix the login page", brief: "", status: "running", startedAt: NOW - 16 * MIN, cost: 0, allowed: [], ...o }) as Job;
const say = (author: string, text: string, ago: number, o: Partial<Message> = {}) => ({ author, text, ts: NOW - ago * MIN, ...o });

/** A morning's work: something of every kind the page can show. */
function seed() {
  channel("launch-1a2b3c", "launch", { status: "inProgress", jobs: [job("j3", {}), job("j2", { agentId: "elliot", status: "blocked", title: "Run the tests", endedAt: NOW - 2 * MIN })] }, [
    say("system", "Paused after 8 turns. Reply to keep the team going.", 90),
    say("user", "Where are we with the **launch**?", 60),
    say("leo", "checking", 59, { meta: { interim: true } }),
    say("leo", "## Almost there\n\n- the login page is `broken`\n- the rest is *fine*", 58),
    say("user", "Nightly build passed", 50, { meta: { sender: { id: "0123abcd", name: "Claude Duet" } } }),
    say("leo", "started job j3: Fix the login page", 16, { kind: "job", meta: { jobId: "j3" } }),
    say("elliot", "started job j2: Run the tests", 10, { kind: "job", meta: { jobId: "j2" } }),
    say("leo", "Still on the form's validation.", 5, { kind: "status", meta: { jobId: "j3" } }),
    say("elliot", "", 2, { kind: "permission", meta: { permission: { agentId: "elliot", jobId: "j2", tool: "Bash", rule: "Bash(bun test)", summary: "Bash: bun test", status: "pending" } } }),
  ]);
  channel("dm-emily-4d5e6f", "dm-emily", { dm: "emily" }, [
    say("user", "Book the room, please", 40),
    say("emily", "@Alex, for **six** or for eight?", 30, { meta: { ask: { open: true } } }),
  ]);
  channel("website-7a8b9c", "website", {}, [
    say("user", "Here's the brief", 20, { meta: { files: [{ id: "0123456789ab", name: "brief.pdf", type: "application/pdf", size: 1200 }] } }),
    say("murphy", "", 8, { kind: "tools", meta: { toolRequest: { agentId: "murphy", tools: [{ name: "outlook_email_search", grants: [] }], reason: "to find the customer's last email", status: "pending" } } }),
    say("guest", "Looks good to me", 4, { meta: { via: "slack", guest: { name: "Robin" } } }),
  ]);
  channel("ideas-0d1e2f", "ideas", { createdAt: NOW - 80 * MIN });
  channel("old-3a4b5c", "old", { status: "archived" }, [say("sherlock", "@Alex, may I?", 1, { meta: { ask: { open: true } } })]);
  sessions = ["dali", "leo", "elliot", "sherlock", "murphy", "emily"].map((agentId) => ({ agentId, title: "", queue: [], ...(agentId === "sherlock" && { busyIn: "website-7a8b9c" }) }) as unknown as SessionView);
  time = NOW - MIN;
  clock.update(sessions);
  time = NOW;
}

const kept = { channels: [...channels], messages: [...messages] };
beforeAll(() => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  port = probe.port!;
  probe.stop(true);
});
// What goes wrong on purpose here is logged, and would read like a failure in the test's own output.
const logged = spyOn(console, "error").mockImplementation(() => {});
beforeEach(async () => {
  logged.mockClear();
  channels.clear();
  messages.clear();
  time = NOW;
  sessions = [];
  clock = new ChatClock(() => time);
  settings = { on: true, port, tunnel: false };
  phones = newPhones();
  expect(await phones.sync()).toBeUndefined();
});
afterEach(() => {
  for (const p of made) p.stop();
  made = [];
});
afterAll(() => {
  channels.clear();
  messages.clear();
  logged.mockRestore();
  for (const [k, v] of kept.channels) channels.set(k, v);
  for (const [k, v] of kept.messages) messages.set(k, v);
  rmSync(tmp, { recursive: true, force: true });
});

// ---------- The answers, and the files the app's tests read ----------

function fixture(name: string, answer: unknown) {
  const file = join(import.meta.dir, "fixtures", name);
  if (!existsSync(file) || process.env.UPDATE_FIXTURES) writeFileSync(file, JSON.stringify(answer, null, 2) + "\n");
  expect(answer).toEqual(JSON.parse(readFileSync(file, "utf8")));
}

test("hello and pairing answer as the app expects them (mobile-hello.json, mobile-pair.json)", async () => {
  phones.startPairing();
  fixture("mobile-hello.json", await (await fetch(`${base()}/mobile/hello`)).json());
  const { body, d } = await pair();
  expect(d).toMatchObject({ name: "Alex’s iPhone", createdAt: NOW });
  // Drawn at random each time, so the file has made-up ones of the same shape.
  expect(body.token).toMatch(/^hmp_[A-Za-z0-9_-]{43}$/);
  expect(body.device.id).toMatch(/^[0-9a-f]{8}$/);
  fixture("mobile-pair.json", { ...body, token: `hmp_${"0123456789".repeat(4)}abc`, device: { ...body.device, id: "0a1b2c3d" } });
});

test("the summary is what the page shows: waiting, working, unread, the team (mobile-summary.json)", async () => {
  time = NOW - 45 * MIN; // paired 45 minutes ago, so what came before counts as read
  const { headers, d } = await pair();
  seed();
  const s = (await (await fetch(`${base()}/api/mobile/summary`, { headers })).json()) as any;
  expect(s.waiting.map((w: any) => [w.kind, w.agent, w.channel, w.text])).toEqual([
    ["permission", "Elliot", "#launch", "wants to use Bash: bun test"],
    ["tools", "Murphy", "#website", "asks for outlook_email_search: to find the customer's last email"],
    ["question", "Emily", "Emily", "@Alex, for six or for eight?"],
  ]); // and not the archived channel's question: nobody can answer there
  expect(s.working.map((w: any) => [w.what, w.agent, w.channel, w.jobId, w.title, w.since])).toEqual([
    ["job", "Leo", "#launch", "j3", "Fix the login page", NOW - 16 * MIN],
    ["chat", "Sherlock", "#website", undefined, undefined, NOW - MIN],
  ]);
  expect(s.channels.map((c: any) => [c.label, c.dm, c.unread, c.last?.kind, c.last?.text])).toEqual([
    ["#launch", false, 3, "permission", "wants to use Bash: bun test"], // two job cards and the permission, not the status line
    ["#website", false, 2, "text", "Looks good to me"],
    ["Emily", true, 1, "text", "@Alex, for six or for eight?"],
    ["#ideas", false, 0, undefined, undefined],
  ]);
  expect(s.badge).toBe(6);
  expect(Object.fromEntries(s.team.map((t: any) => [t.id, t.status]))).toEqual({ dali: "idle", leo: "working", elliot: "waiting", sherlock: "working", murphy: "waiting", emily: "waiting" });
  expect(JSON.stringify(s)).not.toContain("null");
  fixture("mobile-summary.json", s);
  expect(badge(d)).toBe(6);
});

test("a channel's messages are plain text, oldest first, without status lines (mobile-messages.json)", async () => {
  const { headers } = await pair();
  seed();
  const get = async (path: string) => {
    const r = await fetch(`${base()}/api/mobile/${path}`, { headers });
    return { status: r.status, body: (await r.json()) as any };
  };
  const { body } = await get("channels/launch-1a2b3c/messages?limit=20");
  expect(body.messages.map((m: any) => [m.author, m.authorName, m.kind, m.text])).toEqual([
    ["system", "Harmonia", "text", "Paused after 8 turns. Reply to keep the team going."],
    ["user", "Alex", "text", "Where are we with the launch ?"],
    ["leo", "Leo", "text", "Almost there - the login page is broken - the rest is fine"],
    ["user", "Claude Duet", "text", "Nightly build passed"],
    ["leo", "Leo", "job", "started job j3: Fix the login page"],
    ["elliot", "Elliot", "job", "started job j2: Run the tests"],
    ["elliot", "Elliot", "permission", "wants to use Bash: bun test"],
  ]);
  fixture("mobile-messages.json", body);
  expect((await get("channels/launch-1a2b3c/messages?limit=2")).body.messages.map((m: any) => m.kind)).toEqual(["job", "permission"]);
  expect((await get("channels/website-7a8b9c/messages")).body.messages[0].text).toBe("📎 brief.pdf Here's the brief");
  for (const limit of ["0", "-5", "x", "1e9"]) expect((await get(`channels/launch-1a2b3c/messages?limit=${limit}`)).status).toBe(200);
  expect((await get("channels/nope/messages")).status).toBe(404);
  channel("long", "long", {}, [say("leo", "🦁".repeat(400), 1)]);
  const [long] = (await get("channels/long/messages")).body.messages;
  expect([...long.text]).toHaveLength(300);
  expect(long.text).toEndWith("🦁…");
});

test("30 channels at most, the most recently active first", async () => {
  const { headers } = await pair();
  for (let i = 0; i < 40; i++) channel(`c${i}`, `c${i}`, {}, [say("leo", "hi", i)]);
  const s = (await (await fetch(`${base()}/api/mobile/summary`, { headers })).json()) as any;
  expect(s.channels).toHaveLength(30);
  expect(s.channels[0].id).toBe("c0");
  expect(s.channels[29].id).toBe("c29");
});

// ---------- Read, muted, and where pushes go ----------

test("reading a channel, writing in it or muting it takes it off the badge", async () => {
  time = NOW - 45 * MIN;
  const { headers, d } = await pair();
  const other = (await pair("iPad")).d;
  seed();
  expect(badge(d)).toBe(6);
  expect((await post(headers, "seen", { channelId: "launch-1a2b3c", ts: NOW - 10 * MIN })).body).toEqual({ ok: true });
  expect(unread(d, channels.get("launch-1a2b3c")!)).toBe(1); // the permission came after
  await post(headers, "seen", { channelId: "launch-1a2b3c", ts: NOW });
  await post(headers, "seen", { channelId: "launch-1a2b3c", ts: NOW - 60 * MIN }); // an old one that arrives late
  expect(unread(d, channels.get("launch-1a2b3c")!)).toBe(0);
  expect(badge(d)).toBe(3);
  expect(badge(other)).toBe(6); // the other phone hasn't
  // You answered on the Mac: that's read too. An app posting for you doesn't read anything.
  const website = messages.get("website-7a8b9c")!;
  website.push({ id: "s", author: "user", text: "ping", ts: NOW, meta: { sender: { id: "0123abcd", name: "Claude Duet" } } });
  expect(badge(d)).toBe(3);
  website.push({ id: "u", author: "user", text: "thanks", ts: NOW });
  expect(badge(d)).toBe(1);
  expect((await post(headers, "prefs", { notify: "mentions", muted: ["dm-emily-4d5e6f", "nope", 7] })).body).toEqual({ ok: true });
  expect(phones.find(d.id)).toMatchObject({ notify: "mentions", muted: ["dm-emily-4d5e6f"] });
  expect(badge(d)).toBe(0);
  expect(unread(d, channels.get("dm-emily-4d5e6f")!)).toBe(1); // still marked in the list, as on the page

  // A phone with its clock ahead doesn't hide what's still to come.
  await post(headers, "seen", { channelId: "dm-emily-4d5e6f", ts: NOW + 60 * MIN });
  messages.get("dm-emily-4d5e6f")!.push({ id: "n", author: "emily", text: "Booked.", ts: NOW + MIN });
  expect(unread(d, channels.get("dm-emily-4d5e6f")!)).toBe(1);

  expect((await post(headers, "seen", { channelId: "nope", ts: NOW })).status).toBe(404);
  expect((await post(headers, "seen", { channelId: "dm-emily-4d5e6f", ts: "x" })).status).toBe(400);
  expect((await post(headers, "prefs", { notify: "loud" })).status).toBe(400);
  expect((await post(headers, "nothing", {})).status).toBe(404);
});

const APNS = { token: "ab".repeat(32), env: "sandbox", topic: "local.harmonia.ios" } as const;

test("a push token is kept only if it is one, and given back with null", async () => {
  const b = await pair();
  expect((await post(b.headers, "push", APNS)).body).toEqual({ ok: true, apns: false });
  expect(phones.view().devices.map((d) => d.push)).toEqual([true]);
  for (const bad of [{ ...APNS, token: "../../evil" }, { ...APNS, token: "" }, { ...APNS, env: "prod" }, { ...APNS, topic: "a b\r\nx: y" }, {}]) expect((await post(b.headers, "push", bad)).status).toBe(400);
  await post(b.headers, "push", { token: null, env: "sandbox", topic: "x" });
  expect(phones.view().devices.map((d) => d.push)).toEqual([false]);
});

test("the same phone paired again gets each push once, by its new entry's choices", async () => {
  const old = await pair();
  await post(old.headers, "push", APNS);
  await post(old.headers, "prefs", { notify: "all", muted: [] });
  time += 60 * MIN;
  const again = await pair("The same phone, paired again");
  await post(again.headers, "push", APNS);
  expect(phones.view().devices.map((d) => d.push)).toEqual([false, true]);
  channel("launch", "launch");
  const { sent, p } = pushes();
  const count = () => (p.onEvent(event("launch", { text: "hello" })), sent.splice(0).length);
  expect(count()).toBe(1);
  await post(again.headers, "prefs", { notify: "off", muted: [] });
  expect(count()).toBe(0); // and not by what the old entry still says
});

test("a phone that claims another's push token can't keep its notifications from it", async () => {
  const mine = await pair("Mine");
  const other = await pair("Other");
  await post(mine.headers, "push", APNS);
  channel("launch", "launch");
  const { sent, p } = pushes();
  const count = () => (p.onEvent(event("launch", { text: "hello" })), sent.splice(0).length);
  time += 5 * MIN;
  await fetch(`${base()}/api/mobile/summary`, { headers: mine.headers }); // in use since the other was paired
  await post(other.headers, "push", APNS);
  expect(phones.find(mine.d.id)!.push).toEqual(APNS);
  expect(count()).toBe(1); // once, not twice
  // It turns its own off, says it's in front, gives the token back: mine still arrive.
  await post(other.headers, "prefs", { notify: "off", muted: [] });
  expect(count()).toBe(1);
  await post(other.headers, "prefs", { notify: "all", muted: [] });
  const ws = await openPage(other.headers);
  ws.send(JSON.stringify({ type: "active", on: true }));
  expect(await until(() => phones.inFront(other.d.id))).toBe(true);
  expect(count()).toBe(1);
  ws.close();
  await post(other.headers, "push", { token: null });
  expect(count()).toBe(1);
  // The right token with the wrong environment, so that Apple calls it bad: only that entry goes.
  await post(other.headers, "push", { ...APNS, env: "production" });
  const apple = new PhonePushes({ phones, apns: () => true, send: async (to) => (to.env === "production" ? { ok: false, status: 400, reason: "BadDeviceToken", gone: true } : { ok: true }) });
  apple.onEvent(event("launch", { text: "hello" }));
  await sleep(10);
  expect(phones.find(other.d.id)!.push).toBeUndefined();
  expect(phones.find(mine.d.id)!.push).toEqual(APNS);
});

/** Pushes with a sender that only writes down what it was given. */
function pushes(answer: ApnsResult = { ok: true }, apns = true) {
  const sent: { to: any; payload: any }[] = [];
  const p = new PhonePushes({ phones, apns: () => apns, send: async (to, payload) => (sent.push({ to, payload }), answer) });
  return { sent, p };
}
const event = (channelId: string, m: Partial<Message>) => {
  const message = { id: crypto.randomUUID(), ts: time, author: "leo", text: "", ...m } as Message;
  messages.get(channelId)!.push(message);
  return { type: "message" as const, channelId, message };
};
/** A phone's page: its WebSocket, and what it says about itself. */
async function openPage(headers: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers } as any);
  await new Promise((done, fail) => ((ws.onopen = done), (ws.onerror = fail)));
  return ws;
}

test("a message goes to every phone that isn't in front, with the words the page uses", async () => {
  const a = await pair();
  const b = await pair("iPad");
  await pair("No notifications yet");
  phones.setPush(a.d, { ...APNS });
  phones.setPush(b.d, { ...APNS, token: "cd".repeat(32), env: "production" });
  channel("launch", "launch");
  const { sent, p } = pushes();
  time += MIN;
  const e = event("launch", { text: "**Done**, @Alex: the report is in `docs/`" });
  p.onEvent(e);
  expect(sent.map((s) => s.to.token.slice(0, 2))).toEqual(["ab", "cd"]);
  expect(sent[1].to).toEqual({ token: "cd".repeat(32), env: "production", topic: "local.harmonia.ios" });
  const leo = "👨🏻‍🎨 Leo";
  expect(sent[0].payload).toEqual({
    aps: { alert: { title: `${leo} needs you · #launch`, body: "Done , @Alex: the report is in docs/" }, sound: "default", badge: 1, "thread-id": "launch", category: "MESSAGE", "interruption-level": "time-sensitive", "content-available": 1 },
    channel: "launch",
    message: e.message.id,
    kind: "text",
  });
  sent.length = 0;
  p.onEvent(event("launch", { text: "nothing for you" }));
  expect(sent[0].payload.aps["interruption-level"]).toBeUndefined();
  expect(sent[0].payload.aps.badge).toBe(2);
  sent.length = 0;
  p.onEvent(event("launch", { kind: "permission", meta: { permission: { agentId: "leo", tool: "Bash", rule: "", summary: "Bash: ls", status: "pending" } } }));
  expect(sent[0].payload).toMatchObject({ aps: { category: "PERMISSION", "interruption-level": "time-sensitive" }, kind: "permission" });
  sent.length = 0;
  // Yours, the system's, status lines and "checking…" notify nobody.
  for (const m of [{ author: "user", text: "hi" }, { author: "system", text: "Paused" }, { kind: "status" as const, text: "at it" }, { text: "checking", meta: { interim: true } }]) p.onEvent(event("launch", m));
  p.onEvent({ type: "update", channelId: "launch", message: e.message });
  expect(sent).toEqual([]);
  // Without a key there's nothing to send with.
  const none = pushes({ ok: true }, false);
  none.p.onEvent(event("launch", { text: "hello" }));
  expect(none.sent).toEqual([]);
});

test("only a page that says it's in front keeps a push away; being connected isn't enough", async () => {
  const { d, headers } = await pair();
  phones.setPush(d, { ...APNS });
  channel("launch", "launch");
  const { sent, p } = pushes();
  const count = () => (p.onEvent(event("launch", { text: "hello" })), sent.splice(0).length);
  const ws = await openPage(headers);
  expect(await until(() => phones.view().devices[0].online)).toBe(true);
  expect(count()).toBe(1); // connected, and it never said it's in front
  ws.send("not json");
  ws.send(JSON.stringify({ type: "active", on: "yes" }));
  ws.send(JSON.stringify({ type: "active", on: true }));
  expect(await until(() => phones.inFront(d.id))).toBe(true);
  expect(count()).toBe(0);
  ws.send(JSON.stringify({ type: "active", on: false }));
  expect(await until(() => !phones.inFront(d.id))).toBe(true);
  expect(count()).toBe(1);
  // In front, and gone without another word (the app was closed).
  ws.send(JSON.stringify({ type: "active", on: true }));
  expect(await until(() => phones.inFront(d.id))).toBe(true);
  ws.close();
  expect(await until(() => !phones.view().devices[0].online)).toBe(true);
  expect(count()).toBe(1);
});

test("pushes follow the phone's own choices: only mentions, a muted channel, off", async () => {
  const { d } = await pair();
  phones.setPush(d, { ...APNS });
  channel("launch", "launch");
  const { sent, p } = pushes();
  const tell = (m: Partial<Message>) => (p.onEvent(event("launch", m)), sent.splice(0).length);
  const card = { kind: "permission" as const, meta: { permission: { agentId: "leo", tool: "Bash", rule: "", summary: "Bash: ls", status: "pending" as const } } };
  phones.setPrefs(d, "mentions", []);
  expect([tell({ text: "hi" }), tell({ text: "@Alex hi" }), tell(card)]).toEqual([0, 1, 1]);
  phones.setPrefs(d, "all", ["launch"]);
  expect([tell({ text: "hi" }), tell({ text: "@Alex hi" }), tell(card)]).toEqual([0, 0, 1]);
  phones.setPrefs(d, "off", []);
  expect([tell({ text: "@Alex hi" }), tell(card)]).toEqual([0, 0]);
});

test("a job notifies when it ends, once, and not for each step or for one that ended before the server started", async () => {
  const { d } = await pair();
  phones.setPush(d, { ...APNS });
  const running = job("j1", {});
  const c = channel("launch", "launch", { jobs: [running, job("j0", { status: "done" })] }, [say("leo", "started job j1: Fix the login page", 1, { kind: "job", meta: { jobId: "j1" } })]);
  const { sent, p } = pushes();
  const tell = (j: Job, o: Partial<Job>) => p.onEvent({ type: "job", channelId: "launch", job: Object.assign(j, o) });
  tell(running, { activity: "Read: README.md" });
  tell(running, { activity: "Bash: git status" });
  tell(c.jobs[1], {});
  expect(sent).toEqual([]);
  tell(running, { status: "done", activity: undefined });
  tell(running, {});
  expect(sent).toHaveLength(1);
  expect(sent[0].payload).toMatchObject({ aps: { alert: { title: "👨🏻‍🎨 j1 finished · #launch", body: "Fix the login page" }, category: "JOB" }, channel: "launch", message: "launch-m1", kind: "job" });
  // Started again, and then stuck on a permission.
  tell(running, { status: "running" });
  tell(running, { status: "blocked" });
  expect(sent).toHaveLength(2);
  expect(sent[1].payload.aps).toMatchObject({ "interruption-level": "time-sensitive" });
});

test("a push token Apple calls gone is forgotten, one it only refused is kept, and a failure breaks nothing", async () => {
  const { d } = await pair();
  phones.setPush(d, { ...APNS });
  channel("launch", "launch");
  const say1 = event("launch", { text: "hello" });
  pushes({ ok: false, status: 429, reason: "TooManyRequests", gone: false }).p.onEvent(say1);
  await sleep(10);
  expect(phones.find(d.id)!.push).toBeDefined();
  const slow = pushes({ ok: false, status: 410, reason: "Unregistered", gone: true });
  slow.p.onEvent(say1);
  await sleep(10);
  expect(phones.find(d.id)!.push).toBeUndefined();
  // The phone sent a new token while Apple was answering about the old one: the new one stays.
  phones.setPush(d, { ...APNS });
  slow.p.onEvent(say1);
  phones.setPush(d, { ...APNS, token: "ef".repeat(32) });
  await sleep(10);
  expect(phones.find(d.id)!.push?.token).toBe("ef".repeat(32));
  const broken = new PhonePushes({ phones, apns: () => { throw new Error("no settings"); }, send: async () => ({ ok: true }) });
  logged.mockClear();
  expect(() => broken.onEvent(say1)).not.toThrow();
  expect(logged).toHaveBeenCalledTimes(1);
});

test("the test notification says what's missing", async () => {
  const { d } = await pair();
  expect(await pushes({ ok: true }, false).p.test(d)).toContain("no Apple push key");
  expect(await pushes().p.test(d)).toContain("hasn't turned on notifications");
  phones.setPush(d, { ...APNS });
  const ok = pushes();
  expect(await ok.p.test(d)).toBeUndefined();
  expect(ok.sent[0].payload.aps.alert.body).toContain("Alex’s MacBook");
  expect(await pushes({ ok: false, status: 403, reason: "InvalidProviderToken", gone: false }).p.test(d)).toBe("Apple refused the notification: InvalidProviderToken (403).");
  expect(await pushes({ ok: false, status: 0, reason: "Apple's push server didn't answer.", gone: false }).p.test(d)).toBe("Apple's push server didn't answer.");
  expect(await pushes({ ok: false, status: 410, reason: "Unregistered", gone: true }).p.test(d)).toContain("any more");
  expect(phones.find(d.id)!.push).toBeUndefined();
});

// ---------- Pairing's clock, the file, the network ----------

test("a code is good for five minutes", async () => {
  phones.startPairing();
  const { code, expiresAt } = phones.view().pairing!;
  expect(expiresAt).toBe(NOW + 5 * MIN);
  time = expiresAt;
  expect(phones.view().pairing).toBeNull();
  expect(((await (await fetch(`${base()}/mobile/hello`)).json()) as any).pairing).toBe(false);
  const r = await fetch(`${base()}/mobile/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
  expect(r.status).toBe(403);
  expect(phones.list()).toHaveLength(0);
});

test("the link holds every address, with the names and spaces a phone's URL parser reads right", async () => {
  phones.stop();
  settings.tunnel = true;
  phones = newPhones({ name: () => "Alex & Co’s Mac + 1", tunnelUrl: () => "https://quiet-fox.trycloudflare.com" });
  await phones.sync();
  phones.startPairing();
  const { link, code } = phones.view().pairing!;
  expect(link).not.toContain("+");
  const q = new URL(link).searchParams;
  expect([q.get("c"), q.get("n"), q.getAll("u")]).toEqual([code, "Alex & Co’s Mac + 1", [`http://192.168.1.20:${port}`, "https://quiet-fox.trycloudflare.com"]]);
});

test("a phone's name is one short line, whatever it sends", async () => {
  expect((await pair(`  Evil\n\u202ephone\u0000 ${"x".repeat(200)}`)).d.name).toBe(`Evil phone ${"x".repeat(49)}`);
  expect((await pair("")).d.name).toBe("iPhone");
});

test("devices.json: a damaged entry is skipped and a damaged file lets nobody in, without stopping the server", async () => {
  const { headers } = await pair();
  const file = join(tmp, "edited.json");
  const good = phones.list()[0];
  writeFileSync(file, JSON.stringify([{ id: "aaaaaaaa", name: "Cut off", tokenHash: good.tokenHash.slice(0, 20) }, null, 7, { id: "bbbbbbbb", name: "No hash" }, good]));
  phones.stop();
  phones = newPhones({ file });
  await phones.sync();
  expect(phones.list()).toHaveLength(3);
  expect((await fetch(`${base()}/api/mobile/summary`, { headers })).status).toBe(200);
  for (const text of ["{ half a fi", "{}", '"x"']) {
    writeFileSync(file, text);
    phones.stop();
    phones = newPhones({ file });
    await phones.sync();
    expect((await fetch(`${base()}/api/mobile/summary`, { headers })).status).toBe(401);
  }
});

test("a port that's taken is an error to show, not a crash", async () => {
  const second = newPhones();
  expect(await second.sync()).toContain(`Port ${port} is in use`);
  expect(second.view()).toMatchObject({ on: true, addresses: [], error: expect.stringContaining("mobilePort") });
  expect(second.startPairing()).toContain("in use");
  phones.stop();
  expect(await second.sync()).toBeUndefined();
  expect(second.view().error).toBeUndefined();
});

test("on and off clicked quickly end as the last click said, with one door at most", async () => {
  const all = [false, true, false, true, true].map((on) => ((settings.on = on), phones.sync()));
  await Promise.all(all);
  expect(phones.view().addresses).toHaveLength(1);
  expect((await fetch(`${base()}/mobile/hello`)).status).toBe(200);
  settings.on = false;
  await phones.sync();
  expect(await fetch(`${base()}/mobile/hello`).then(() => "open", () => "closed")).toBe("closed");
});

test("only addresses on the Mac's own networks count as near", () => {
  const nics = { en0: [{ address: "203.0.113.20", netmask: "255.255.255.128", family: "IPv4", internal: false }] };
  for (const ip of ["192.168.1.5", "10.1.2.3", "172.31.0.1", "169.254.3.4", "100.100.1.1", "127.0.0.1", "::ffff:192.168.1.5", "::1", "203.0.113.99"]) expect([ip, onLocalNetwork(ip, nics)]).toEqual([ip, true]);
  for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "203.0.113.200", "::ffff:8.8.8.8", "2001:db8::1", "", undefined]) expect([ip, onLocalNetwork(ip, nics)]).toEqual([ip, false]);
});

// ---------- The door (phone-door.ts) ----------

/** A raw connection: what came back on it, and when it ended. */
function dial(to: number, first = "") {
  const c = { got: "", closed: false, s: connect(to, "127.0.0.1") };
  c.s.on("connect", () => first && c.s.write(first));
  c.s.on("data", (d) => (c.got += d));
  c.s.on("error", () => {});
  c.s.on("close", () => (c.closed = true));
  return c;
}
const HELLO = "GET /mobile/hello HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";

test("nobody from outside the Mac's networks gets past the door, or a word out of it", async () => {
  let asked = 0;
  const http = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (asked++, new Response("hello")) });
  const seen: string[] = [];
  const door = new Door(http.port!, (ip) => (seen.push(ip), false));
  const c = dial(await door.open(0, "0.0.0.0"), HELLO);
  expect(await until(() => c.closed)).toBe(true);
  expect([c.got, asked, seen]).toEqual(["", 0, ["127.0.0.1"]]);
  door.close();
  http.stop(true);
  // And the phones' door asks onLocalNetwork, which has its own test below.
  expect(readFileSync(join(import.meta.dir, "..", "phones.ts"), "utf8")).toContain("new Door(this.http.port!, onLocalNetwork,");
});

test("the server behind the door answers only what came through it", async () => {
  const behind = (phones as any).http.port as number;
  const r = await fetch(`http://127.0.0.1:${behind}/mobile/hello`);
  expect([r.status, await r.json()]).toEqual([403, { error: "Phones come in on another port." }]);
});

test("a stranger gets one answer, a few seconds and a few KB; a phone keeps its connection", async () => {
  phones.stop();
  phones = newPhones({ limits: { ...LIMITS, strangerMs: 400 } });
  await phones.sync();
  const { headers } = await pair();
  // One answer, then the connection ends.
  const polite = dial(port, HELLO);
  expect(await until(() => polite.closed, 300)).toBe(true);
  expect(polite.got).toStartWith("HTTP/1.1 200");
  // Says nothing, or never finishes: over when its time is up, however busy it looks.
  const slow = [dial(port), dial(port, HELLO.slice(0, -2)), dial(port, "POST /mobile/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 3000\r\n\r\n{")];
  const drip = setInterval(() => slow.forEach((c) => c.s.write("a")), 50);
  await sleep(200);
  expect(slow.map((c) => c.closed)).toEqual([false, false, false]);
  expect(await until(() => slow.every((c) => c.closed), 600)).toBe(true);
  clearInterval(drip);
  // Sends without end: past 32 KB it isn't even read any more.
  const flood = dial(port, `POST /mobile/other HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 50000000\r\n\r\n${"x".repeat(100_000)}`);
  expect(await until(() => flood.closed, 1000)).toBe(true);
  // A phone's connection answers again and again, long after a stranger's would be gone, and may send a lot.
  const own = dial(port);
  const ask = `GET /api/mobile/summary HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: ${headers.authorization}\r\n\r\n`;
  own.s.write(ask);
  await sleep(700);
  own.s.write(ask);
  expect(await until(() => own.got.split("HTTP/1.1 200").length === 3)).toBe(true);
  expect(own.closed).toBe(false);
  own.s.destroy();
  const big = await fetch(`${base()}/api/mobile/seen`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ channelId: "x".repeat(5_000_000), ts: 1 }) });
  expect(big.status).toBe(404); // read whole, and there's no such channel
});

test("what a stranger sends waits outside after the first KB, and comes in once it's known to be a phone", async () => {
  let read = 0;
  let from = 0;
  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req, s) => {
      from = s.requestIP(req)!.port;
      for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) read += chunk.length;
      return new Response("got it");
    },
  });
  const door = new Door(http.port!, () => true);
  const size = 20_000_000;
  const c = dial(await door.open(0, "0.0.0.0"), `POST / HTTP/1.1\r\nHost: x\r\nContent-Length: ${size}\r\n\r\n${"x".repeat(size)}`);
  expect(await until(() => from > 0)).toBe(true);
  await sleep(300);
  expect(read).toBeLessThan(2_000_000); // a chunk or so more than the limit, and then nothing
  const stopped = read;
  await sleep(100);
  expect(read).toBe(stopped);
  expect(door.vouch(from, "p1")).toBe(true);
  expect(await until(() => c.got.endsWith("got it"))).toBe(true);
  expect(read).toBe(size);
  c.s.destroy();
  door.close();
  http.stop(true);
});

test("a connection the server is done with ends, also when the phone never closes its side", async () => {
  const http = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, s) => (door.vouch(s.requestIP(req)!.port, "p1"), new Response("bye", { headers: { connection: "close" } })) });
  const door: Door = new Door(http.port!, () => true, { ...LIMITS, strangerMs: 300 });
  const s = connect({ port: await door.open(0, "0.0.0.0"), host: "127.0.0.1", allowHalfOpen: true });
  let got = "";
  s.on("data", (d) => (got += d));
  s.on("error", () => {});
  s.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n");
  expect(await until(() => got.endsWith("bye"))).toBe(true);
  expect(door.count()).toEqual({ strangers: 0, phones: 1 });
  expect(await until(() => door.count().phones === 0, 1500)).toBe(true);
  s.destroy();
  door.close();
  http.stop(true);
});

test("strangers take each other's places, one address only its own; a phone has a limit too", async () => {
  const http = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: (req, s) => new Response(String(door.vouch(s.requestIP(req)!.port, req.headers.get("x-phone") ?? ""))) });
  const door: Door = new Door(http.port!, () => true, { ...LIMITS, perAddress: 3, strangers: 5, perPhone: 2, phones: 3 });
  const at = await door.open(0, "0.0.0.0");
  const from = (localAddress: string) => {
    const c = { closed: false, s: connect({ port: at, host: "127.0.0.1", localAddress }) };
    c.s.on("error", () => {});
    c.s.on("close", () => (c.closed = true));
    return c;
  };
  const a: ReturnType<typeof from>[] = [];
  for (let i = 0; i < 4; i++) a.push(from("127.0.0.1")), await sleep(20);
  expect(await until(() => a[0].closed)).toBe(true);
  expect(a.map((c) => c.closed)).toEqual([true, false, false, false]);
  expect(door.count()).toEqual({ strangers: 3, phones: 0 });
  // Other addresses of this computer's own, which only Linux gives out without being asked to.
  if (process.platform === "linux") {
    const b: ReturnType<typeof from>[] = [];
    for (const ip of ["127.0.0.2", "127.0.0.3", "127.0.0.4"]) b.push(from(ip)), await sleep(20);
    expect(await until(() => a[1].closed)).toBe(true); // the oldest of all makes room
    expect([...a.slice(2), ...b].map((c) => c.closed)).toEqual([false, false, false, false, false]);
    expect(door.count()).toEqual({ strangers: 5, phones: 0 });
  }
  const phone = (id: string) => dial(at, `GET / HTTP/1.1\r\nHost: x\r\nX-Phone: ${id}\r\n\r\n`);
  const calls: ReturnType<typeof dial>[] = [];
  for (const id of ["p1", "p1", "p1", "p2", "p2"]) {
    const c = phone(id);
    await until(() => c.got.endsWith("true") || c.got.endsWith("false"));
    calls.push(c);
  }
  // Two for one phone, three for all; and with strangers all around, phones came in every time.
  expect(calls.map((c) => c.got.endsWith("true"))).toEqual([true, true, false, true, false]);
  door.dismiss("p1");
  expect(await until(() => calls[0].closed && calls[1].closed)).toBe(true);
  expect(calls[3].closed).toBe(false);
  door.close();
  expect(await until(() => calls[3].closed)).toBe(true);
  expect(door.count()).toEqual({ strangers: 0, phones: 0 });
  http.stop(true);
});

test("a Host only a public name server can give out isn't the Mac's", () => {
  for (const h of ["192.168.1.5:4750", "[::1]:4750", "127.0.0.1", "localhost:4750", "Alexs-MacBook.local.:4750", "mac.home.arpa", "mac.tail1.ts.net:4750", "studio.example.edu:4750"]) expect([h, localName(h, "studio.example.edu")]).toEqual([h, true]);
  for (const h of [null, "", "evil.example", "192.168.1.5.evil.example:4750", "local.evil.example", "evillocal.example", "x.studio.example.edu", "a.b"]) expect([h, localName(h, "studio.example.edu")]).toEqual([h, false]);
});

test("addresses: the .local name, the network, then Tailscale; no loopback, virtual or self-given ones", () => {
  const v4 = (address: string, internal = false) => ({ address, netmask: "255.255.255.0", family: "IPv4", internal });
  const nics = {
    lo0: [v4("127.0.0.1", true)],
    utun4: [v4("100.101.102.103")],
    utun5: [v4("10.8.0.2")],
    bridge100: [v4("192.168.64.1")],
    en0: [{ ...v4("fe80::1"), family: "IPv6" }, v4("192.168.1.20")],
    en5: [v4("169.254.10.10")],
  };
  const list = (local: string) => networkAddresses(4750, nics, local).map((a) => `${a.kind} ${a.url}`);
  expect(list("Alexs-MacBook")).toEqual(["lan http://Alexs-MacBook.local:4750", "lan http://192.168.1.20:4750", "lan http://10.8.0.2:4750", "tailscale http://100.101.102.103:4750"]);
  expect(list("")[0]).toBe("lan http://192.168.1.20:4750");
  expect(networkAddresses(4750, { lo0: nics.lo0 }, "Alexs-MacBook")).toEqual([]);
});

test.skipIf(process.platform === "win32")("the Mac says it's there on the local network while phone access is on, and stops with it", async () => {
  phones.stop();
  const said = join(tmp, "dns-sd.args");
  const program = join(tmp, "dns-sd");
  writeFileSync(program, `#!/bin/sh\nfor a in "$@"; do echo "$a" >> "${said}"; done\necho $$ > "${said}.pid"\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
  phones = newPhones({ dnsSd: program });
  await phones.sync();
  expect(await until(() => existsSync(`${said}.pid`))).toBe(true);
  expect(readFileSync(said, "utf8").trim().split("\n")).toEqual(["-R", "Alex’s MacBook", "_harmonia._tcp", ".", String(port)]);
  const pid = Number(readFileSync(`${said}.pid`, "utf8"));
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  expect(alive()).toBe(true);
  settings.on = false;
  await phones.sync();
  expect(await until(() => !alive())).toBe(true);
});
