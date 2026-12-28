// "Heading out" (heading-out.ts, Team.headOut): everything stops and waits in a list, nothing starts while it's on, and
// it goes on, or goes to one teammate, only when you say so. Stub runs only (no `claude`).
import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Team } = await import("../team");
const { channels, createChannel, dmOf, messages, saveMessages } = await import("../store");
const { DATA } = await import("../paths");
const { HEADING_OUT_FILE, OUT_REFUSED, savedReport } = await import("../heading-out");

const tmp = mkdtempSync(join(tmpdir(), "harmonia-out-"));
const RESUME = join(DATA, "resume.json");
const clean = () => [HEADING_OUT_FILE, RESUME].forEach((f) => rmSync(f, { force: true }));
beforeEach(() => {
  clean();
  // The channels are shared by the tests: one left with a card waiting would be in the next one's list.
  for (const c of channels.values()) for (const j of c.jobs) if (j.status === "blocked") j.status = "stopped";
});
afterAll(() => {
  clean();
  rmSync(tmp, { recursive: true, force: true });
});

const team = () => new Team(() => {}, "http://127.0.0.1:1") as any;
const until = async (ok: () => unknown) => {
  const deadline = Date.now() + 15_000;
  while (!ok() && Date.now() < deadline) await Bun.sleep(25);
  expect(!!ok()).toBe(true);
};
const file = () => JSON.parse(readFileSync(HEADING_OUT_FILE, "utf8"));
const idle = (t: any) => !t.busy.size && !t.jobRuns.size && ![...t.queue.values()].some((q: string[]) => q.length);
const working = (ch: any) => ch.jobs.every((j: any) => j.activity === "Read: README.md");
const saved = (t: any) => t.headingOut().items.every((i: any) => i.state !== "saving");
const texts = (id: string, author?: string) => messages.get(id)!.filter((m) => !author || m.author === author).map((m) => m.text);
const card = (t: any, ch: any, job: any, rule = "Bash(ls)") =>
  t.post(ch, { author: job.agentId, kind: "permission", text: "", meta: { permission: { agentId: job.agentId, jobId: job.id, tool: "Bash", rule, summary: rule, status: "pending" } } });
const blockedJob = (t: any, ch: any, agentId = "murphy") => {
  const job = { id: `j${ch.nextJob++}`, kind: "job", agentId, sessionId: crypto.randomUUID(), title: "Waits", brief: "b", status: "blocked", startedAt: Date.now(), cost: 0, allowed: [], report: "Can I list the files?" };
  ch.jobs.push(job);
  return { job, msg: card(t, ch, job) };
};

test("nothing running: safe at once, and pressing it again changes nothing", () => {
  const events: any[] = [];
  const t = new Team((e) => events.push(e), "http://127.0.0.1:1") as any;
  t.headOut();
  expect(t.headingOut()).toMatchObject({ on: true, items: [], sendTo: "emily" });
  expect(events).toContainEqual({ type: "headingOut", headingOut: t.headingOut() });
  const { since } = file();
  t.headOut();
  expect(file().since).toBe(since);
  expect(t.resumeStopped()).toEqual([]);
  expect(file().on).toBe(false);
});

test("a job saves, reports and goes on in its own session; every way to start one is refused meanwhile", async () => {
  const t = team();
  const ch = createChannel("out-save", tmp);
  expect(t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow" })).toStartWith("Started");
  const job = ch.jobs[0];
  await until(() => working(ch));
  t.headOut();
  t.headOut(); // twice: still one line
  expect(t.headingOut().items).toHaveLength(1);
  expect(t.headingOut().items[0]).toMatchObject({ state: "saving", kind: "job", jobId: "j1", chat: "#out-save" });
  await until(() => saved(t));
  const item = file().items[0];
  expect(item.state).toBe("paused");
  expect(item.where).toContain("Left: the change itself");
  expect(item.where).not.toContain("PAUSED");
  expect(job.status).toBe("stopped");
  // Its report doesn't wake its chat side.
  await Bun.sleep(100);
  expect(t.busy.size).toBe(0);

  expect(t.startJob(ch, "elliot", { title: "New", brief: "x" })).toBe(OUT_REFUSED);
  expect(t.startJob(ch, "elliot", { title: "Go on", brief: "x", continue_job: "j1" })).toBe(OUT_REFUSED);
  expect(t.messageJob(ch, "elliot", "j1", "more")).toContain("Not delivered");
  const reply = t.post(ch, { author: "elliot", text: "hm" });
  expect(t.feedback(ch, reply.id, "shorter")).toBe(OUT_REFUSED);
  expect(t.retry(ch, reply.id)).toBe(OUT_REFUSED);
  t.runJob(ch, job, "anything", true); // any other way in
  expect(ch.jobs).toHaveLength(1);
  expect(t.jobRuns.size).toBe(0);

  const session = job.sessionId;
  const before = job.cost;
  expect(t.resumeStopped()).toEqual([]);
  expect(job.status as string).toBe("running");
  expect(t.headingOut()).toMatchObject({ on: false, items: [] });
  await until(() => (job.status as string) === "done" && idle(t));
  expect(job.sessionId).toBe(session);
  expect(job.cost).toBeGreaterThan(before);
  expect(ch.jobs).toHaveLength(1);
}, 40_000);

test("a job that never answers is stopped when time is up, with its last known step", async () => {
  const t = team();
  t.saveWithin = 900;
  const ch = createChannel("out-deaf", tmp);
  t.startJob(ch, "murphy", { title: "Deaf", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  t.headOut();
  await until(() => saved(t));
  expect(file().items[0]).toMatchObject({ state: "cut" });
  expect(file().items[0].where).toContain("Last seen: Read: README.md");
  await until(() => idle(t));
  expect(ch.jobs[0].status).toBe("stopped");
  expect(ch.jobs[0].report).toContain("Its last known step");
  expect(file().items[0].state).toBe("cut");
}, 20_000);

test("a job that ends by itself while saving isn't run again: its teammate reads the report when you're back", async () => {
  const t = team();
  const ch = createChannel("out-ends", tmp);
  t.startJob(ch, "leo", { title: "Short", brief: "stub-deaf" });
  t.headOut();
  await until(() => saved(t));
  expect(t.headingOut().items[0].state).toBe("done");
  expect(ch.jobs[0].status).toBe("done");
  expect(texts(ch.id, "leo")).toHaveLength(1); // the job's card
  t.resumeStopped();
  expect(ch.jobs[0].status).toBe("done");
  expect(t.busy.get("leo")?.events.join()).toContain('Your job j1 "Short" finished');
  await until(() => idle(t));
}, 20_000);

test("a job waiting for an OK: Allow is kept and used when you're back", async () => {
  const t = team();
  const ch = createChannel("out-card", tmp);
  const { job, msg } = blockedJob(t, ch);
  const other = blockedJob(t, ch);
  t.headOut();
  expect(t.headingOut().items.map((i: any) => i.state)).toEqual(["card", "card"]);
  expect(t.headingOut().items[0].where).toContain("Bash(ls)");
  t.decide(ch, msg.id, "once");
  expect(t.jobRuns.size).toBe(0);
  expect(msg.meta!.permission!.status).toBe("once");
  expect(file().items[0]).toMatchObject({ state: "paused", allow: ["Bash(ls)"] });
  t.resumeStopped();
  expect(job.status).toBe("running");
  expect(job.allowed).toEqual(["Bash(ls)"] as never[]);
  expect(other.job.status).toBe("blocked"); // still yours to answer
  expect(other.msg.meta!.permission!.status).toBe("pending");
  await until(() => job.status === "done" && idle(t));
}, 20_000);

test("Deny while it's on stops the job, and there's nothing left of it to resume", async () => {
  const t = team();
  const ch = createChannel("out-deny", tmp);
  const { job, msg } = blockedJob(t, ch);
  t.headOut();
  t.decide(ch, msg.id, "denied");
  expect(job.status).toBe("stopped");
  expect(t.headingOut().items[0].state).toBe("done");
  await until(() => idle(t));
  t.resumeStopped();
  expect(t.jobRuns.size).toBe(0);
}, 20_000);

test("a message while it's on gets a short answer and starts nothing, from you, a sender or Slack", async () => {
  const t = team();
  const ch = createChannel("out-message", tmp);
  t.headOut();
  const prompts: string[] = [];
  const tools = t.chatTools.bind(t);
  t.chatTools = (c: any, id: string) => {
    const real = tools(c, id);
    return { ...real, startJob: (i: any) => (prompts.push(real.startJob(i)), prompts.at(-1)) };
  };
  t.userMessage(ch, "@Elliot start a job please");
  await until(() => prompts.length === 1 && idle(t));
  expect(prompts[0]).toBe(OUT_REFUSED);
  t.userMessage(ch, "@Elliot start a job please", undefined, { sender: { id: "s", name: "App" } });
  await until(() => prompts.length === 2 && idle(t));
  t.userMessage(ch, "@Elliot start a job please", undefined, { via: "slack" });
  await until(() => prompts.length === 3 && idle(t));
  expect(prompts).toEqual([OUT_REFUSED, OUT_REFUSED, OUT_REFUSED]);
  expect(texts(ch.id, "elliot").length).toBe(3);
  t.guestMessage(ch, "Guest", "@Elliot start a job please");
  await Bun.sleep(150);
  expect(t.busy.size).toBe(0);
  expect(ch.jobs).toHaveLength(0);
  expect(t.headingOut().items).toHaveLength(0);
}, 30_000);

test("every turn's prompt says so while it's on, and not after", async () => {
  const t = team();
  const ch = createChannel("out-note", tmp);
  t.headOut();
  t.userMessage(ch, "@Murphy still there?");
  await until(() => texts(ch.id, "murphy").length === 1 && idle(t));
  expect(texts(ch.id, "murphy")[0]).toContain("start nothing now"); // the stub's answer to OUT_NOTE
  t.resumeStopped();
  t.userMessage(ch, "@Murphy and now?");
  await until(() => texts(ch.id, "murphy").length === 2 && idle(t));
  expect(texts(ch.id, "murphy")[1]).toContain("Got it");
}, 20_000);

test("a reply that's going finishes; the messages waiting behind it go on when you're back", async () => {
  const t = team();
  const a = createChannel("out-reply", tmp);
  const b = createChannel("out-waiting", tmp);
  t.userMessage(a, "@Sherlock look at this");
  await until(() => t.busy.has("sherlock"));
  t.userMessage(b, "@Sherlock and this");
  await until(() => t.queue.get("sherlock")?.length);
  t.headOut();
  expect(t.headingOut().items.map((i: any) => [i.kind, i.state])).toEqual([["reply", "saving"], ["waiting", "paused"]]);
  expect(t.headingOut().items[1].where).toContain("and this");
  await until(() => saved(t) && idle(t));
  expect(texts(a.id, "sherlock")).toHaveLength(1);
  expect(texts(b.id, "sherlock")).toHaveLength(0);
  // The count of turns before a pause mustn't hold it back.
  t.turnsLeft.set(b.id, 0);
  t.resumeStopped();
  await until(() => texts(b.id, "sherlock").length && idle(t));
  expect(texts(a.id, "sherlock")).toHaveLength(1);
  expect(texts(b.id).some((x) => x.startsWith("Paused after"))).toBe(false);
}, 30_000);

test("a reply cut off by the time limit is written again when you're back", async () => {
  const t = team();
  t.saveWithin = 100;
  const ch = createChannel("out-cut-reply", tmp);
  const m = t.userMessage(ch, "@Leo stub-slow please");
  await until(() => t.busy.has("leo"));
  t.headOut();
  await until(() => saved(t) && idle(t));
  expect(file().items[0]).toMatchObject({ kind: "reply", state: "cut", answers: m.id });
  expect(texts(ch.id, "leo").filter((x) => x !== "checking")).toHaveLength(0);
  t.resumeStopped();
  await until(() => messages.get(ch.id)!.some((x) => x.author === "leo" && !x.meta?.interim) && idle(t));
  expect(messages.get(ch.id)!.findLast((x) => x.author === "leo")!.meta?.answers).toBe(m.id);
}, 40_000);

test("back on while jobs are still saving: they stop once, then go on", async () => {
  const t = team();
  const ch = createChannel("out-early", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow" });
  await until(() => working(ch));
  const picks: string[] = [];
  const pickUp = t.pickUpJob.bind(t);
  t.pickUpJob = (...a: any[]) => (picks.push(a[1].id), pickUp(...a));
  t.headOut();
  t.resumeStopped();
  expect(picks).toEqual([]); // two runs on one session would mix up
  await until(() => picks.length === 1);
  expect(ch.jobs[0].status).toBe("running");
  t.stopJob(ch, "j1");
  await until(() => idle(t));
  expect(picks).toEqual(["j1"]);
}, 30_000);

test("a restart halfway through resuming: what was picked up isn't picked up again", async () => {
  const ch = createChannel("out-half", tmp);
  const t0 = team();
  for (const id of ["elliot", "murphy"]) t0.startJob(ch, id, { title: id, brief: "stub-slow" });
  await until(() => working(ch));
  t0.headOut();
  await until(() => saved(t0) && idle(t0));
  // The Mac dies after the first one was written down as picked up.
  const h = file();
  h.items[0].resumed = true;
  h.since -= 7 * 86_400_000; // and stays off for a week
  writeFileSync(HEADING_OUT_FILE, JSON.stringify(h));
  const t = team();
  t.resumeAfterRestart();
  expect(t.jobRuns.size).toBe(0);
  expect(t.headingOut()).toMatchObject({ on: true, items: [{ resumed: true }, {}] });
  t.resumeStopped();
  expect([...t.jobRuns.keys()]).toEqual([`${ch.id}:${h.items[1].jobId}`]);
  t.stopJob(ch, h.items[1].jobId);
  await until(() => idle(t));
  // And once more, now that it's off: nothing.
  const after = team();
  after.resumeAfterRestart();
  expect(after.resumeStopped()).toEqual([]);
  expect(after.jobRuns.size).toBe(0);
}, 30_000);

test("an update's restart while it's on keeps the list and resumes nothing", async () => {
  const t = team();
  const ch = createChannel("out-update", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  t.headOut();
  t.userMessage(dmFor(t, "dali"), "hello"); // a short answer, cut off too
  await until(() => t.busy.has("dali"));
  t.closeForRestart();
  expect(existsSync(RESUME)).toBe(false);
  expect(file().items.map((i: any) => [i.kind, i.state])).toEqual([["job", "cut"], ["reply", "cut"]]);
  await Bun.sleep(2000); // both runs have ended
  ch.jobs[0].status = "stopped"; // as store.ts loads it
  writeFileSync(RESUME, JSON.stringify({ at: Date.now(), jobs: [{ channelId: ch.id, jobId: "j1" }] }));
  const next = team();
  next.resumeAfterRestart();
  expect(next.jobRuns.size + next.busy.size).toBe(0);
  expect(next.headingOut()).toMatchObject({ on: true });
  expect(existsSync(RESUME)).toBe(false);
}, 30_000);

const dmFor = (_t: any, id: string) => dmOf(id) ?? createChannel(`dm ${id}`, tmp, id);

test("send the list: nothing goes on, the teammate gets it in your DM, and is next time's default", async () => {
  const t = team();
  const ch = createChannel("out-send", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow" });
  await until(() => working(ch));
  t.headOut();
  await until(() => saved(t));
  const dm = dmFor(t, "leo");
  t.sendStopped(dm);
  expect(ch.jobs[0].status).toBe("stopped");
  const sent = messages.get(dm.id)!.find((m) => m.author === "system")!;
  expect(sent.text).toContain("**#out-send** · Elliot · Job j1: Slow (stopped)");
  expect(sent.text).toContain("Left: the change itself");
  expect(t.busy.get("leo")?.channelId).toBe(dm.id);
  await until(() => idle(t));
  expect(t.jobRuns.size).toBe(0);
  expect(team().headingOut()).toMatchObject({ on: false, sendTo: "leo" }); // also after a restart
}, 30_000);

test("send the list while something is still saving stops it first", async () => {
  const t = team();
  const ch = createChannel("out-send-early", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  t.headOut();
  t.sendStopped(dmFor(t, "dali"));
  expect(messages.get(dmOf("dali")!.id)!.at(-1)!.text).toContain("last known step");
  await until(() => idle(t));
  expect(ch.jobs[0].status).toBe("stopped");
}, 30_000);

test("a chat that's archived or gone, or a teammate that's gone, is named and left out", async () => {
  const t = team();
  const ch = createChannel("out-gone", tmp);
  const item = (o: object) => ({ id: crypto.randomUUID(), channelId: ch.id, chat: "#out-gone", agentId: "leo", kind: "waiting", what: "Messages", where: "", state: "paused", events: ["x"], ...o });
  const old = createChannel("out-archived", tmp);
  old.status = "archived";
  t.headOut();
  t.out.items = [item({ channelId: "nope", chat: "#old" }), item({ channelId: old.id, chat: "#out-archived" }), item({ agentId: "nobody" }), item({ kind: "job", jobId: "j99" })];
  const skipped = t.resumeStopped();
  expect(skipped).toHaveLength(4);
  expect(skipped.join()).toContain("#old, Leo: Messages (the chat is gone)");
  expect(t.busy.size).toBe(0);
  t.headOut();
  t.out.items = [item({ channelId: "nope", chat: "#old" })];
  t.sendStopped(dmFor(t, "emily")); // the list still says it
  expect(messages.get(dmOf("emily")!.id)!.at(-1)!.text).toContain("#old");
  await until(() => idle(t));
  saveMessages(ch.id);
}, 20_000);

test("a job a reply wanted to start just then is in the list", async () => {
  const t = team();
  const ch = createChannel("out-refused", tmp);
  t.userMessage(ch, "@Elliot look");
  await until(() => t.busy.has("elliot"));
  const [turn] = [...t.turns.values()] as any[];
  t.headOut();
  expect(turn.tools.startJob({ title: "Fix it", brief: "b" })).toBe(OUT_REFUSED);
  await until(() => saved(t) && idle(t));
  expect(t.headingOut().items[0]).toMatchObject({ state: "paused", where: "Wanted to start: Fix it." });
  t.resumeStopped();
  expect(t.busy.get("elliot").events.join()).toContain("start it now if it's still wanted");
  await until(() => idle(t));
}, 20_000);

test("the report's PAUSED or FINISHED", () => {
  expect(savedReport("PAUSED\nDone: a")).toEqual({ finished: false, report: "Done: a" });
  expect(savedReport("**FINISHED.** All done")).toEqual({ finished: true, report: "All done" });
  expect(savedReport("Earlier answer\n\nPAUSED: half")).toEqual({ finished: false, report: "Earlier answer\n\nhalf" });
  expect(savedReport("no word")).toEqual({ finished: false, report: "no word" });
});
