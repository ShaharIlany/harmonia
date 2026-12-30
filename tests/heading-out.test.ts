// "Heading out" (heading-out.ts, Team.headOut): everything stops and waits in a list, nothing starts while it's on, and
// it goes on, or goes to one teammate, only when you say so. Stub runs only (no `claude`).
import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  // A reply still being written would save its team's list again, on, into the next test file.
  for (const t of teams) t.out = { on: false, items: [] };
  clean();
  rmSync(tmp, { recursive: true, force: true });
});

const teams: any[] = [];
const team = () => {
  const t = new Team(() => {}, "http://127.0.0.1:1") as any;
  teams.push(t);
  return t;
};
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
  expect(messages.get(ch.id)!.filter((m) => m.author === "leo" && m.kind === "job")).toHaveLength(1); // the job's card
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

test("a restart halfway through resuming: what had been picked up died with it, so both go on, once", async () => {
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
  expect(t.headingOut().items.map((i: any) => i.resumed)).toEqual([undefined, undefined]);
  t.resumeStopped();
  expect([...t.jobRuns.keys()].sort()).toEqual(h.items.map((i: any) => `${ch.id}:${i.jobId}`).sort());
  for (const i of h.items) t.stopJob(ch, i.jobId);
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
  expect(savedReport("Earlier answer\n\nPAUSED: half", "PAUSED: half")).toEqual({ finished: false, report: "Earlier answer\n\nhalf" });
  expect(savedReport("Earlier answer\n\nFINISHED", "FINISHED")).toEqual({ finished: true, report: "Earlier answer" });
  // Only where the last answer starts: further down it's about a part of the work.
  expect(savedReport("PAUSED\nTwo steps.\n\n## FINISHED\nThe first").finished).toBe(false);
  expect(savedReport("PAUSED\nTwo steps.\n\n## FINISHED\nThe first").report).toBe("Two steps.\n\n## FINISHED\nThe first");
  expect(savedReport("Stopped here.\nFINISHED: step 1").finished).toBe(false);
  expect(savedReport("no word")).toEqual({ finished: false, report: "no word" });
});

// ---------- work that got lost, or was done twice ----------

const sent = (id: string) => messages.get(dmOf(id)!.id)!.filter((m) => m.author === "system");

test("a job that has answered, and is only held open by what it left running, is done at once with its own report", async () => {
  const t = team();
  const ch = createChannel("out-open", tmp);
  t.startJob(ch, "elliot", { title: "Open", brief: "stub-open" });
  await until(() => t.answered.size === 1);
  t.answered.get(ch.jobs[0]).at -= 60_000; // a while ago
  t.headOut();
  await until(() => saved(t)); // not after the 5 minutes
  expect(ch.jobs[0]).toMatchObject({ status: "done", report: "(stub) All done, and the server is up." });
  expect(file().items[0]).toMatchObject({ state: "done", where: "(stub) All done, and the server is up." });
  t.resumeStopped();
  expect(t.jobRuns.size).toBe(0);
  expect(t.busy.get("elliot").events.join()).toContain('Your job j1 "Open" finished');
  await until(() => idle(t));
}, 30_000);

test("the same job, with the time up or the app closed before it has stopped: still done, never run again", async () => {
  const t = team();
  const ch = createChannel("out-open-cut", tmp);
  t.startJob(ch, "elliot", { title: "Open", brief: "stub-open" });
  await until(() => t.answered.size === 1);
  t.headOut();
  const before = readFileSync(HEADING_OUT_FILE, "utf8");
  t.cutSaving();
  await until(() => idle(t));
  expect(ch.jobs[0]).toMatchObject({ status: "done", report: "(stub) All done, and the server is up." });
  expect(file().items[0].state).toBe("done");
  // Killed right after the button instead: the list still says "saving".
  writeFileSync(HEADING_OUT_FILE, before);
  Object.assign(ch.jobs[0], { status: "stopped", report: undefined }); // as store.ts loads it
  const next = team();
  next.resumeAfterRestart();
  expect(next.headingOut().items[0].state).toBe("done");
  expect(ch.jobs[0]).toMatchObject({ status: "done", report: "(stub) All done, and the server is up." });
  next.resumeStopped();
  expect(next.jobRuns.size).toBe(0);
  expect(next.busy.get("elliot").events.join()).toContain("the server is up");
  await until(() => idle(next));
}, 30_000);

test("a job that answers while saving gets a moment to close by itself before it's stopped", async () => {
  const t = team();
  t.closeWithin = 600;
  const ch = createChannel("out-grace", tmp);
  t.startJob(ch, "elliot", { title: "Open", brief: "stub-open stub-deaf" });
  await until(() => t.jobRuns.size);
  const run = [...t.jobRuns.values()][0] as any;
  let stops = 0;
  const stop = run.stop;
  run.stop = () => (stops++, stop());
  t.headOut();
  await until(() => t.answered.size === 1);
  await Bun.sleep(200);
  expect(stops).toBe(0);
  await until(() => stops === 1 && saved(t) && idle(t));
  expect(ch.jobs[0].status).toBe("done");
}, 30_000);

test("a message still with Mozart is in the list, gets no hurried answer, and goes on when you're back", async () => {
  const t = team();
  const ch = createChannel("out-mozart", tmp);
  const m = t.userMessage(ch, "@Murphy the message on its way");
  expect(t.busy.size).toBe(0); // nobody has it yet
  t.headOut();
  expect(t.headingOut().items).toHaveLength(1);
  expect(file().items[0]).toMatchObject({ kind: "message", state: "paused", where: "Alex: @Murphy the message on its way" });
  await Bun.sleep(300);
  expect(t.busy.size).toBe(0);
  // One you write now is answered as always, and has the first one read along with it.
  t.userMessage(ch, "@Murphy and hello");
  await until(() => texts(ch.id, "murphy").length === 1 && idle(t));
  expect(t.resumeStopped()).toEqual([]);
  await until(() => texts(ch.id, "murphy").length === 2 && idle(t));
  const last = messages.get(ch.id)!.findLast((x) => x.author === "murphy")!;
  expect(last.meta?.answers).toBe(m.id);
  expect(last.text).not.toContain("start nothing now");
}, 30_000);

test("a message with Mozart survives a restart, and is in the list you send", async () => {
  const t = team();
  const ch = createChannel("out-mozart-restart", tmp);
  t.userMessage(ch, "@Murphy hold this");
  t.headOut();
  const next = team();
  next.resumeAfterRestart();
  next.sendStopped(dmFor(next, "emily"));
  expect(sent("emily").at(-1)!.text).toContain("**#out-mozart-restart** · nobody yet · ");
  expect(sent("emily").at(-1)!.text).toContain("hold this");
  await until(() => idle(next));
  expect(texts(ch.id, "murphy")).toHaveLength(0);
}, 30_000);

test("send the list, then on again before the job has stopped: it's still cut off, and goes on", async () => {
  const t = team();
  const ch = createChannel("out-again", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  t.headOut();
  t.sendStopped(dmFor(t, "dali"));
  t.headOut();
  expect(t.headingOut().items.find((i: any) => i.jobId)).toMatchObject({ state: "cut" });
  await until(() => idle(t));
  expect(file().items.find((i: any) => i.jobId)).toMatchObject({ state: "cut" });
  expect(ch.jobs[0].status).toBe("stopped");
  t.resumeStopped();
  expect(ch.jobs[0].status).toBe("running");
  t.stopJob(ch, "j1");
  await until(() => idle(t));
}, 30_000);

test("back on, then on again before the job has stopped: asked once, and it goes on once", async () => {
  const t = team();
  const ch = createChannel("out-again-back", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow" });
  await until(() => working(ch));
  t.headOut();
  t.resumeStopped();
  t.headOut();
  await until(() => saved(t) && idle(t));
  expect(t.headingOut().items).toMatchObject([{ state: "paused", jobId: "j1" }]);
  expect(ch.jobs[0].status).toBe("stopped"); // it didn't go on while you're away
  t.resumeStopped();
  expect(ch.jobs[0].status).toBe("running");
  t.stopJob(ch, "j1");
  await until(() => idle(t));
}, 30_000);

test("the same with a reply: not saving any more, and answered once", async () => {
  const t = team();
  const ch = createChannel("out-again-reply", tmp);
  const m = t.userMessage(ch, "@Sherlock stub-slow please");
  await until(() => t.busy.has("sherlock"));
  t.busy.get("sherlock").events.push("[12:00] (event) a note it was given");
  t.headOut();
  t.sendStopped(dmFor(t, "dali"));
  t.headOut();
  const item = () => t.headingOut().items.find((i: any) => i.kind === "reply" && i.agentId === "sherlock");
  expect(item().state).toBe("cut");
  await until(() => idle(t));
  await Bun.sleep(1200); // and nobody answers it in a hurry
  const answers = () => messages.get(ch.id)!.filter((x) => x.author === "sherlock" && !x.meta?.interim);
  expect(answers()).toHaveLength(0);
  expect(item().state).toBe("cut");
  t.resumeStopped();
  expect(t.busy.get("sherlock").events.join().match(/a note it was given/g)).toHaveLength(1);
  await until(() => answers().length === 1 && idle(t));
  await Bun.sleep(300);
  expect(t.busy.has("sherlock")).toBe(false);
  expect(answers()).toHaveLength(1);
  expect(answers()[0].meta?.answers).toBe(m.id);
}, 40_000);

test("a job refused a tool that then pauses shows its card, and goes on with your answer", async () => {
  const t = team();
  const ch = createChannel("out-pause-card", tmp);
  t.startJob(ch, "elliot", { title: "Asks", brief: "[x] stub-slow stub-permission: Bash ls; Write /a" });
  await until(() => working(ch));
  t.headOut();
  await until(() => saved(t) && idle(t));
  const cards = () => messages.get(ch.id)!.filter((m) => m.kind === "permission");
  expect(cards().map((m) => m.meta!.permission!.status)).toEqual(["pending", "pending"]);
  expect(file().items[0]).toMatchObject({ state: "paused" });
  expect(t.headingOut().items[0].where).toContain("your OK");
  const [ls, write] = cards();
  t.decide(ch, write.id, "denied");
  expect(t.busy.get("elliot").events.join()).toContain("goes on without it");
  t.decide(ch, ls.id, "once");
  await until(() => idle(t));
  expect(ch.jobs[0].status).toBe("stopped");
  expect(file().items[0].allow).toEqual([ls.meta!.permission!.rule]);
  t.resumeStopped();
  expect(ch.jobs[0].status).toBe("running");
  expect(ch.jobs[0].allowed).toEqual([ls.meta!.permission!.rule]);
  await until(() => idle(t));
  expect(cards()).toHaveLength(2); // what you denied isn't asked again
}, 40_000);

test("a list that can't be written says so, and is tried again", async () => {
  const t = team();
  t.retryWrite = 150;
  const ch = createChannel("out-disk", tmp);
  t.startJob(ch, "leo", { title: "Short", brief: "stub-deaf" });
  mkdirSync(`${HEADING_OUT_FILE}.tmp`); // stands in for a full disk
  try {
    t.headOut();
    expect(existsSync(HEADING_OUT_FILE)).toBe(false);
    expect(t.headingOut()).toMatchObject({ on: true, unsaved: true });
    await until(() => saved(t));
    expect(t.headingOut().unsaved).toBe(true);
  } finally {
    rmSync(`${HEADING_OUT_FILE}.tmp`, { recursive: true });
  }
  await until(() => !t.headingOut().unsaved);
  expect(file()).toMatchObject({ on: true, items: [{ state: "done" }] });
  // Turning it off has to stick too, or the next start would bring the list back.
  mkdirSync(`${HEADING_OUT_FILE}.tmp`);
  try {
    t.resumeStopped();
    expect(team().headingOut().on).toBe(false);
  } finally {
    rmSync(`${HEADING_OUT_FILE}.tmp`, { recursive: true });
  }
  await until(() => idle(t));
}, 30_000);

test("send the list: the message is on disk before the list is cleared, and a crash in between sends it once", async () => {
  const t = team();
  const ch = createChannel("out-send-crash", tmp);
  const { job } = blockedJob(t, ch, "murphy");
  t.headOut();
  const listed = readFileSync(HEADING_OUT_FILE, "utf8");
  const dm = dmFor(t, "leo");
  const onDisk = () => readFileSync(join(DATA, "messages", `${dm.id}.json`), "utf8");
  const n = sent("leo").length;
  let atClear: string | undefined;
  const save = t.saveOut.bind(t);
  t.saveOut = () => {
    if (!t.out.on) atClear ??= onDisk();
    save();
  };
  t.sendStopped(dm);
  expect(atClear).toContain("#out-send-crash");
  expect(sent("leo")).toHaveLength(n + 1);
  await until(() => idle(t));
  // The crash: the message is there, and so is the list.
  writeFileSync(HEADING_OUT_FILE, listed);
  delete dm.lastSeen.leo;
  const next = team();
  next.resumeAfterRestart();
  expect(next.headingOut()).toMatchObject({ on: false, sendTo: "leo" });
  expect(file().on).toBe(false);
  expect(sent("leo")).toHaveLength(n + 1);
  expect(next.busy.get("leo")?.channelId).toBe(dm.id); // and Leo still gets to it
  expect(job.status).toBe("blocked");
  await until(() => idle(next));
}, 30_000);

test("a list whose message can't be saved stays, and says why", async () => {
  const t = team();
  const ch = createChannel("out-send-disk", tmp);
  blockedJob(t, ch, "murphy");
  t.headOut();
  const dm = dmFor(t, "emily");
  const n = sent("emily").length;
  const blocker = join(DATA, "messages", `${dm.id}.now.json.tmp`);
  mkdirSync(blocker);
  try {
    expect(t.sendStopped(dm)).toContain("Couldn't save");
  } finally {
    rmSync(blocker, { recursive: true });
  }
  expect(t.headingOut()).toMatchObject({ on: true, items: [{ state: "card" }] });
  expect(t.busy.size).toBe(0);
  expect(t.sendStopped(dm)).toBeUndefined();
  expect(sent("emily")).toHaveLength(n + 1);
  await until(() => idle(t));
}, 30_000);

test("a job that reports PAUSED with FINISHED further down goes on when you're back", async () => {
  const t = team();
  const ch = createChannel("out-word", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow stub-report-heading" });
  await until(() => working(ch));
  t.headOut();
  await until(() => saved(t) && idle(t));
  expect(ch.jobs[0].report).toContain("FINISHED");
  expect(file().items[0].state).toBe("paused");
}, 30_000);

test("a job that fails while saving is listed as failed, and its teammate hears of it", async () => {
  const t = team();
  const ch = createChannel("out-fail", tmp);
  t.startJob(ch, "elliot", { title: "Fails", brief: "stub-fail" });
  t.headOut();
  await until(() => saved(t) && idle(t));
  expect(ch.jobs[0].status).toBe("failed");
  expect(file().items[0]).toMatchObject({ state: "failed", where: "(stub) The connection dropped." });
  t.resumeStopped();
  expect(t.jobRuns.size).toBe(0);
  expect(t.busy.get("elliot").events.join()).toContain("failed. Its report");
  await until(() => idle(t));
}, 30_000);

test("a follow-up without an @, in a reply that ends while it's on, goes to Mozart when you're back", async () => {
  const t = team();
  const ch = createChannel("out-follow", tmp);
  const asked: string[] = [];
  const coordinate = t.coordinate.bind(t);
  t.coordinate = (...a: any[]) => (asked.push(a[1].text), coordinate(...a));
  t.userMessage(ch, "@Sherlock Murphy, can you try it?"); // the stub's answer quotes it
  await until(() => t.busy.has("sherlock"));
  asked.length = 0;
  t.headOut();
  await until(() => saved(t) && idle(t));
  const reply = messages.get(ch.id)!.findLast((m) => m.author === "sherlock")!;
  expect(asked).toEqual([]);
  expect(file().items).toMatchObject([{ kind: "reply", state: "done", follow: reply.id }]);
  // A brief answer to what you write meanwhile has nothing to follow.
  t.userMessage(ch, "@Leo?");
  await until(() => texts(ch.id, "leo").length === 1 && idle(t));
  expect(file().items).toHaveLength(1);
  asked.length = 0;
  t.resumeStopped();
  expect(asked).toEqual([reply.text]);
  await until(() => idle(t));
}, 30_000);

test("what follows a reply whose bubbles are still coming out isn't lost either", async () => {
  const t = team();
  const ch = createChannel("out-bubbles", tmp);
  t.turnsLeft.set(ch.id, 5);
  t.afterReply(ch, "sherlock", { text: "found it\n---\n**@Murphy** can you try it?", sessionId: "s", isError: false, denials: [] });
  t.afterReply(ch, "elliot", { text: "done\n---\nMurphy, you too?", sessionId: "s", isError: false, denials: [] });
  t.headOut();
  expect(t.headingOut().items).toMatchObject([{ kind: "waiting", agentId: "murphy" }, { kind: "message", where: "Elliot: done" }]);
  await Bun.sleep(2000);
  expect(t.busy.size).toBe(0);
  expect(t.headingOut().items).toHaveLength(2);
  t.resumeStopped();
  expect(t.busy.has("murphy")).toBe(true);
  await until(() => idle(t));
}, 30_000);

test("a list that can't be read comes up on, and names the copy that was kept", () => {
  for (const bad of ['{"on": true, "items": [{"id"', "null", '{"on":true}', '{"on":true,"items":[null]}', '{"on":true,"items":[{"id":"1"}, 7]}']) {
    clean();
    writeFileSync(HEADING_OUT_FILE, bad);
    const t = team();
    t.resumeAfterRestart();
    const { on, items, damaged } = t.headingOut();
    expect({ on, items }).toEqual({ on: true, items: [] });
    expect(readFileSync(join(DATA, damaged), "utf8")).toBe(bad);
    expect(team().headingOut().damaged).toBe(damaged); // until you've seen it
    t.resumeStopped();
    expect(team().headingOut()).toMatchObject({ on: false });
    expect(team().headingOut().damaged).toBeUndefined();
  }
  for (const f of readdirSync(DATA)) if (f.includes(".corrupt-")) rmSync(join(DATA, f));
});

test("quitting while it's on stops what's still running first, and off it changes nothing", async () => {
  const t = team();
  const ch = createChannel("out-quit", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  const run = [...t.jobRuns.values()][0] as any;
  let stops = 0;
  const stop = run.stop;
  run.stop = () => (stops++, stop());
  await t.quit();
  expect(stops).toBe(0);
  t.headOut();
  await t.quit();
  expect(stops).toBe(1);
  expect(await Promise.race([run.done.then(() => "ended"), Bun.sleep(0).then(() => "running")])).toBe("ended");
  expect(file().items[0].state).toBe("cut");
  ch.jobs[0].status = "stopped";
}, 30_000);

test("one bad line in the list costs only that line", () => {
  const ch = createChannel("out-bad-line", tmp);
  const good = { id: "1", channelId: ch.id, chat: "#out-bad-line", agentId: "leo", kind: "waiting", what: "Messages", where: "x", state: "paused" };
  writeFileSync(HEADING_OUT_FILE, JSON.stringify({ on: true, since: 5, sendTo: "leo", items: [null, good, { ...good, state: "odd" }, { ...good, events: [3] }] }));
  const t = team();
  t.resumeAfterRestart();
  expect(t.headingOut()).toMatchObject({ on: true, sendTo: "leo", items: [{ id: "1" }] });
  expect(t.headingOut().damaged).toContain(".corrupt-");
  for (const f of readdirSync(DATA)) if (f.includes(".corrupt-")) rmSync(join(DATA, f));
});

const stoppedJob = (ch: any, n: number) => {
  const job = { id: `j${ch.nextJob++}`, kind: "job", agentId: "elliot", sessionId: crypto.randomUUID(), title: `Part ${n}`, brief: "stub-slow", status: "stopped", startedAt: 1, endedAt: 2, cost: 0, allowed: [] };
  ch.jobs.push(job);
  return { job, item: { id: `i${n}`, channelId: ch.id, chat: `#${ch.name}`, agentId: "elliot", kind: "job", jobId: job.id, what: job.title, where: "x", state: "paused" } };
};

test("killed during Resume everything: what had been picked up is offered again, once each", async () => {
  const ch = createChannel("out-kill-resume", tmp);
  const all = [1, 2, 3, 4, 5].map((n) => stoppedJob(ch, n));
  // As the file is when the third one starts.
  writeFileSync(HEADING_OUT_FILE, JSON.stringify({ on: true, since: 5, items: all.map(({ item }, n) => ({ ...item, ...(n < 3 && { resumed: true }) })) }));
  const t = team();
  t.resumeAfterRestart();
  expect(t.jobRuns.size).toBe(0);
  t.resumeStopped();
  expect(t.jobRuns.size).toBe(5);
  await until(() => idle(t));
}, 60_000);

test("killed right after Resume everything: the jobs and the replies are back in the list, until they've got going", async () => {
  const t = team();
  t.landWithin = 1500;
  const ch = createChannel("out-kill-after", tmp);
  const { item } = stoppedJob(ch, 1);
  t.userMessage(ch, "@Leo hello");
  await until(() => t.busy.has("leo"));
  t.headOut();
  t.out.items.push(item);
  t.cutSaving();
  await until(() => idle(t));
  const seen = ch.lastSeen.leo;
  t.resumeStopped();
  expect(t.headingOut().on).toBe(false);
  const killed = readFileSync(HEADING_OUT_FILE, "utf8");
  await until(() => idle(t));
  expect(file().going).toBeUndefined();

  writeFileSync(HEADING_OUT_FILE, killed);
  const next = team();
  next.resumeAfterRestart();
  expect(next.headingOut()).toMatchObject({ on: true });
  expect(next.headingOut().items.map((i: any) => [i.kind, i.resumed]).sort()).toEqual([["job", undefined], ["reply", undefined]]);
  expect(ch.lastSeen.leo).toBe(seen); // so Leo reads the message again
  next.resumeStopped();
  expect(next.jobRuns.has(`${ch.id}:${item.jobId}`)).toBe(true);
  expect(next.busy.get("leo")?.channelId).toBe(ch.id);
  await until(() => idle(next));
}, 60_000);

for (const wait of [0, 1500])
  test(`back on before a job has saved, and heading out again ${wait} ms later: it's paused, not finished, and goes on`, async () => {
    const t = team();
    const ch = createChannel("out-twice", tmp);
    t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow" });
    await until(() => working(ch));
    t.headOut();
    t.resumeStopped();
    await Bun.sleep(wait);
    t.headOut();
    await until(() => saved(t) && idle(t));
    expect(file().items).toMatchObject([{ kind: "job", state: "paused" }]);
    t.resumeStopped();
    expect(t.jobRuns.size).toBe(1);
    await until(() => idle(t));
  }, 60_000);

test("back on, heading out again, then the list is sent: nothing it lists runs", async () => {
  const t = team();
  const ch = createChannel("out-twice-send", tmp);
  t.startJob(ch, "elliot", { title: "Slow", brief: "stub-slow" });
  await until(() => working(ch));
  t.headOut();
  t.resumeStopped();
  t.headOut();
  t.sendStopped(dmFor(t, "leo"));
  await until(() => idle(t));
  expect(ch.jobs[0].status).toBe("stopped");
  expect(t.jobRuns.size).toBe(0);
}, 60_000);

test("green means every bubble is posted and on disk, and so is who the reply names", async () => {
  const t = team();
  const ch = createChannel("out-green", tmp);
  const disk = () => JSON.parse(readFileSync(join(DATA, "messages", `${ch.id}.json`), "utf8")).filter((m: any) => m.author === "leo").length;
  // One that's being written, and one whose bubbles are still coming.
  t.userMessage(ch, "@Leo stub-bubbles");
  await until(() => t.busy.has("leo"));
  let atGreen = -1;
  t.emit = (e: any) => {
    if (e.type === "headingOut" && e.headingOut.on && e.headingOut.items.every((i: any) => i.state !== "saving") && atGreen < 0) atGreen = disk();
  };
  t.headOut();
  await until(() => atGreen >= 0);
  expect(atGreen).toBe(3);
  await until(() => idle(t));
  t.resumeStopped();
  await until(() => idle(t));
  t.afterReply(ch, "leo", { text: "one\n---\ntwo\n---\nthree", sessionId: "s", isError: false, denials: [] });
  atGreen = -1;
  t.headOut();
  expect(atGreen).toBe(6);
  await Bun.sleep(2500);
  expect(texts(ch.id, "leo")).toHaveLength(6); // and none of them twice
}, 60_000);

test("the list says what a job still needs your OK for, as you answer its cards", () => {
  const t = team();
  const ch = createChannel("out-needs", tmp);
  const { job, msg } = blockedJob(t, ch, "murphy");
  const second = card(t, ch, job, "Write");
  t.headOut();
  const where = () => t.headingOut().items.find((i: any) => i.jobId === job.id).where;
  expect(where()).toContain("Needs your OK for Bash(ls), Write");
  t.decide(ch, second.id, "once");
  expect(where()).toContain("Needs your OK for Bash(ls):");
  t.decide(ch, msg.id, "denied");
  expect(where()).not.toContain("Needs your OK");
});

test("a job that has answered but waits for its tests may not be finished, and goes on when you're back if you say so", async () => {
  const t = team();
  t.closeWithin = 200;
  const ch = createChannel("out-waits", tmp);
  t.startJob(ch, "elliot", { title: "Tests", brief: "stub-wait" });
  const job = ch.jobs[0];
  await until(() => t.answered.has(job));
  t.headOut();
  expect(t.headingOut().items).toMatchObject([{ jobId: "j1", state: "saving" }]);
  await until(() => saved(t) && idle(t));
  expect(file().items).toMatchObject([{ state: "done", left: ["bun test"], where: "(stub) The tests are running. I'll report when they're done." }]);
  expect(job.status).toBe("done");
  const session = job.sessionId;
  expect(t.carryOn(file().items[0].id, true)).toBe(true);
  t.resumeStopped();
  expect(job.status as string).toBe("running");
  expect(job.sessionId).toBe(session);
  await until(() => idle(t) || t.answered.has(job));
  t.stopJob?.(ch, job);
  for (const run of t.jobRuns.values()) run.stop();
  await until(() => idle(t));
}, 40_000);

test("the same job, with the time up or the app closed before it has stopped, goes on too if you say so", async () => {
  for (const how of ["time", "closed"]) {
    const t = team();
    t.closeWithin = 60_000;
    const ch = createChannel(`out-waits-${how}`, tmp);
    t.startJob(ch, "elliot", { title: "Tests", brief: "stub-wait" });
    const job = ch.jobs[0];
    await until(() => t.answered.has(job));
    t.headOut();
    if (how === "time") {
      t.cutSaving();
      await until(() => idle(t));
    } else await t.quit();
    expect(job.status).toBe("done");
    expect(file().items).toMatchObject([{ state: "done", left: ["bun test"] }]);
    const next = team();
    next.resumeAfterRestart();
    expect(next.carryOn(file().items[0].id, true)).toBe(true);
    next.resumeStopped();
    expect(next.jobRuns.has(`${ch.id}:${job.id}`)).toBe(true);
    for (const run of next.jobRuns.values()) run.stop();
    await until(() => idle(next));
  }
}, 60_000);

test("a job stopped with something still running may not be finished: it goes on only if you say so", async () => {
  for (const go of [false, true]) {
    const t = team();
    t.closeWithin = 200;
    const ch = createChannel(`out-unsure-${go}`, tmp);
    t.startJob(ch, "elliot", { title: "Open", brief: "stub-open" });
    const job = ch.jobs[0];
    await until(() => t.answered.has(job));
    t.headOut();
    await until(() => saved(t) && idle(t));
    const [item] = t.headingOut().items;
    expect(item).toMatchObject({ state: "done", unsure: true });
    expect(item.where).toStartWith("Still running when it was stopped: bun dev.");
    expect(t.carryOn("nope", true)).toBe(false);
    if (go) expect(t.carryOn(item.id, true)).toBe(true);
    expect(!!file().items[0].carryOn).toBe(go);
    const next = team(); // the choice is still there after a restart
    next.resumeAfterRestart();
    next.resumeStopped();
    expect(next.jobRuns.has(`${ch.id}:${job.id}`)).toBe(go);
    // Its teammate gets the report either way, and is told what's happening to the job.
    const events = next.busy.get("elliot").events.join("\n");
    expect(events).toContain("the server is up");
    expect(events).toContain("may not be finished");
    expect(events.includes("Your job j1 here goes on")).toBe(go);
    await until(() => idle(next));
  }
}, 60_000);

test("a job that ended with nothing running, or that you stopped, is no question", async () => {
  const t = team();
  const ch = createChannel("out-sure", tmp);
  t.startJob(ch, "elliot", { title: "Quick", brief: "stub-deaf" }); // it ends by itself
  t.startJob(ch, "leo", { title: "Open", brief: "stub-open" });
  await until(() => t.answered.has(ch.jobs[1]));
  t.headOut();
  t.stopJob(ch, "j2");
  await until(() => saved(t) && idle(t));
  for (const i of t.headingOut().items) {
    expect(i.unsure).toBeUndefined();
    expect(t.carryOn(i.id, true)).toBe(false);
  }
}, 30_000);

/** The folder a channel's messages are written to, unwritable for as long as `body` runs. */
const diskFull = (id: string, body: () => void) => {
  const f = join(DATA, "messages", `${id}.json`);
  rmSync(f, { force: true });
  mkdirSync(f, { recursive: true });
  writeFileSync(join(f, "x"), "");
  try {
    body();
  } finally {
    rmSync(f, { recursive: true, force: true });
  }
};

for (const then of ["the app restarts", "you press it again"])
  test(`the list couldn't be sent, a message comes in, and ${then}: the message is in the list that's sent`, async () => {
    const t = team();
    const ch = createChannel("out-late", tmp);
    const { item } = stoppedJob(ch, 1);
    t.headOut();
    t.out.items.push(item);
    const { since } = t.out;
    const dm = dmFor(t, "leo");
    diskFull(dm.id, () => expect(t.sendStopped(dm)).toContain("Couldn't save"));
    const late = t.post(ch, { author: "user", text: "and the late one" });
    t.parkMessage(ch, late, {});
    t.saveOut();
    saveMessages(dm.id);
    const events: any[] = [];
    const next = then === "the app restarts" ? team() : t;
    next.emit = (e: any) => events.push(e);
    if (next === t) expect(t.sendStopped(dm)).toBeUndefined();
    else next.resumeAfterRestart();
    const lists = messages.get(dm.id)!.filter((m) => m.meta?.headingOut === since);
    expect(lists).toHaveLength(1);
    expect(lists[0].text).toContain("Part 1");
    expect(lists[0].text).toContain("and the late one");
    expect(events).toContainEqual({ type: "update", channelId: dm.id, message: lists[0] });
    expect(next.headingOut().on).toBe(false);
    await until(() => idle(next));
  }, 30_000);

test("two quit signals, or one after an update's restart, list a reply once", async () => {
  for (const first of ["quit", "closeForRestart"]) {
    const t = team();
    const ch = createChannel(`out-signals-${first}`, tmp);
    t.headOut();
    t.userMessage(ch, "@Leo hello");
    await until(() => t.busy.has("leo"));
    t[first]();
    await Promise.all([t.quit(), t.quit()]);
    expect(file().items).toMatchObject([{ kind: "reply", agentId: "leo" }]);
    clean();
  }
}, 30_000);

const notes = (id: string) => messages.get(id)!.filter((m) => m.meta?.outNote);
const FULL = "… The full report is on the job's card.";
const steps = (id: string) => notes(id).map((m) => `${m.author} ${m.meta!.outNote!.step}`);
const fakeRun = (t: any, ch: any, agentId: string, title: string) => {
  const job = { id: `j${ch.nextJob++}`, kind: "job", agentId, sessionId: crypto.randomUUID(), title, brief: "b", status: "running", startedAt: Date.now(), cost: 0, allowed: [] };
  ch.jobs.push(job);
  t.jobRuns.set(`${ch.id}:${job.id}`, { send: () => true, stop() {}, done: Promise.resolve() });
  return job;
};
const ends = (t: any, ch: any, job: any, state: string, where: string) => {
  t.jobRuns.delete(`${ch.id}:${job.id}`);
  t.settle(t.out.items.find((i: any) => i.jobId === job.id && i.channelId === ch.id), state, where);
};

test("each teammate says in the chat that it's closing and when it has closed, and the chat you pressed it in hears when all has", async () => {
  const t = team();
  const a = createChannel("out-say-a", tmp);
  const b = createChannel("out-say-b", tmp);
  const here = createChannel("out-say-here", tmp);
  t.turnsLeft.set(a.id, 3);
  const jobs = [fakeRun(t, a, "murphy", "Run the flows"), fakeRun(t, a, "murphy", "Check the bar"), fakeRun(t, a, "leo", "Plan"), fakeRun(t, b, "murphy", "Other")];
  t.headOut(here.id);
  expect(steps(a.id)).toEqual(["murphy closing", "leo closing"]);
  expect(notes(a.id)[0].text).toBe("Closing 2 jobs, saving where I am:\n- **j1** (Run the flows)\n- **j2** (Check the bar)");
  expect(notes(b.id)[0].text).toBe("Closing **j1** (Other), saving where I am.");
  t.headOut(a.id);
  expect(notes(a.id)).toHaveLength(2);

  ends(t, a, jobs[0], "paused", "Done: two of three, @Alex.\nLeft: @Leo's flow.\n\nThe details, at length.");
  expect(steps(a.id)).toEqual(["murphy closing", "leo closing"]); // one message for both its jobs
  ends(t, a, jobs[1], "done", "Done: all of it.");
  expect(notes(a.id).at(-1)!.text).toBe("**j1** (Run the flows) is closed.\nDone: two of three, @Alex.\nLeft: @Leo's flow.\n… The full report is on the job's card.\n\n**j2** (Check the bar) is closed, and had ended by itself.\nDone: all of it.");
  ends(t, a, jobs[2], "failed", "no network");
  expect(notes(a.id).at(-1)).toMatchObject({ author: "leo", text: "**j3** (Plan) failed before it could stop: no network" });
  expect(steps(here.id)).toEqual([]);
  ends(t, b, jobs[3], "paused", "I was halfway.");
  expect(notes(b.id).at(-1)!.text).toBe("**j1** (Other) is closed.\nI was halfway.");
  expect(notes(here.id).map((m) => m.text)).toEqual([
    "Everything is closed, but 1 wasn't saved. It's safe to close Harmonia.\n\nWhat's left:\n" +
      "- Leo in #out-say-a: **j3** (Plan) failed before it could stop: no network\n" +
      "- Murphy in #out-say-a: **j1** (Run the flows). Left: @Leo's flow. Read the full report on its card.\n" +
      "- Murphy in #out-say-b: **j1** (Other). Its report: I was halfway. Read the full report on its card.\n" +
      "\n1 job had finished.",
  ]);
  expect(t.headingOut().items.filter((i: any) => i.lost)).toHaveLength(1); // the bar counts the same ones

  // Nobody was woken, none of it counts as a turn, waits on you or is read by a teammate.
  expect(idle(t)).toBe(true);
  expect(t.turnsLeft.get(a.id)).toBe(3);
  expect(notes(a.id).some((m) => m.meta!.ask)).toBe(false);
  t.wake(a, "sherlock");
  expect(t.busy.has("sherlock")).toBe(false);
  t.saveOut();
  expect([notes(a.id), notes(b.id), notes(here.id)].map((n) => n.length)).toEqual([4, 2, 1]);
});

test("a job that didn't stop in time, or said nothing, is told as it is, once its run is gone", async () => {
  const t = team();
  t.saveWithin = 900;
  const ch = createChannel("out-say-cut", tmp);
  t.startJob(ch, "murphy", { title: "Deaf", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  t.headOut();
  await until(() => saved(t));
  if (t.jobRuns.size) expect(steps(ch.id)).toEqual(["murphy closing"]);
  await until(() => notes(ch.id).length === 3);
  expect(notes(ch.id)[1].text).toMatch(/^\*\*j1\*\* \(Deaf\) didn't stop in time, so it was closed where it was, without a report\. The last step I know of: (Read|Bash): \S/);
  expect(steps(ch.id)[2]).toBe("system all"); // no chat was open
  const { closedText } = await import("../heading-out");
  expect(closedText([{ ...file().items[0], state: "paused", silent: true, where: "ran ls" }])).toBe("**j1** (Deaf) is closed, but it left no report. The last step I know of: ran ls");
}, 20_000);

test("the closed message is built from the report the job saved, and comes for one stopped when the time ran out, too", async () => {
  const t = team();
  t.saveWithin = 3000;
  const ch = createChannel("out-say-both", tmp);
  t.startJob(ch, "murphy", { title: "Saves", brief: "stub-slow" });
  t.startJob(ch, "murphy", { title: "Deaf", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  t.headOut(ch.id);
  await until(() => ch.jobs[0].status === "stopped");
  expect(steps(ch.id)).toEqual(["murphy closing"]); // the other one hasn't stopped
  await until(() => steps(ch.id).length === 3);
  expect(steps(ch.id)).toEqual(["murphy closing", "murphy closed", "system all"]);
  const { shortReport } = await import("../heading-out");
  const [first, second] = notes(ch.id)[1].text.split("\n\n");
  expect(ch.jobs[0].report).toContain("(stub)");
  expect(first).toBe(`**j1** (Saves) is closed.\n${shortReport(ch.jobs[0].report!)}`);
  expect(second).toStartWith("**j2** (Deaf) didn't stop in time, so it was closed where it was, without a report. The last step I know of: ");
}, 20_000);

test("killed or restarted halfway: each message comes once, the missing ones at the next start", async () => {
  const t = team();
  const ch = createChannel("out-say-again", tmp);
  const first = fakeRun(t, ch, "leo", "One");
  fakeRun(t, ch, "murphy", "Two");
  t.headOut(ch.id);
  ends(t, ch, first, "paused", "Left: half.");
  const before = file();
  delete before.items[0].state; // the list as it was before Leo's job had stopped
  before.items[0].state = "saving";
  t.closeForRestart();
  expect(steps(ch.id)).toEqual(["leo closing", "murphy closing", "leo closed"]); // Slack wouldn't get any more now
  writeFileSync(HEADING_OUT_FILE, JSON.stringify(before));
  for (let i = 0; i < 2; i++) {
    const next = team();
    next.resumeAfterRestart();
    expect(steps(ch.id)).toEqual(["leo closing", "murphy closing", "leo closed", "murphy closed", "system all"]);
  }
});

test("nothing says it's all closed when nothing was going, when the list isn't on disk, or when you're back first", async () => {
  const t = team();
  const ch = createChannel("out-say-not", tmp);
  t.headOut(ch.id);
  expect(notes(ch.id)).toEqual([]);
  t.resumeStopped();

  const job = fakeRun(t, ch, "leo", "One");
  t.retryWrite = 60_000;
  t.headOut(ch.id);
  mkdirSync(`${HEADING_OUT_FILE}.tmp`); // the list can't be written
  ends(t, ch, job, "paused", "Left: half.");
  expect(steps(ch.id)).toEqual(["leo closing", "leo closed"]);
  rmSync(`${HEADING_OUT_FILE}.tmp`, { recursive: true });
  t.saveOut();
  expect(steps(ch.id)).toEqual(["leo closing", "leo closed", "system all"]);
  t.out = { on: false, items: [] };

  const back = createChannel("out-say-back", tmp);
  fakeRun(t, back, "leo", "Two");
  t.headOut(back.id);
  expect(t.sendStopped(dmOf("emily") ?? createChannel("dm emily", tmp, "emily"))).toBeUndefined();
  expect(steps(back.id)).toEqual(["leo closing", "leo closed"]);
  await until(() => idle(t) || t.jobRuns.size);
  t.jobRuns.clear();
  await until(() => idle(t));
}, 20_000);

test("a job that's closing posts no progress update", async () => {
  const t = team();
  const ch = createChannel("out-say-status", tmp);
  t.startJob(ch, "murphy", { title: "Slow", brief: "stub-slow stub-deaf" });
  await until(() => working(ch));
  const status = () => messages.get(ch.id)!.filter((m) => m.kind === "status" && m.meta?.jobId).length;
  await t.postJobStatus(ch, ch.jobs[0]);
  expect(status()).toBe(1);
  const late = t.postJobStatus(ch, ch.jobs[0]); // being written when you press it
  t.headOut();
  await late;
  await t.postJobStatus(ch, ch.jobs[0]);
  expect(status()).toBe(1);
  t.cutSaving();
  await until(() => idle(t));
}, 20_000);

test("the short version of a report: its Done and Left, or its start", async () => {
  const { shortReport } = await import("../heading-out");
  expect(shortReport("**Done:**\n- a one\n- b two\n\n**Left:** the tests\n\nMore")).toBe("Done: a one; b two\nLeft: the tests\n… The full report is on the job's card.");
  expect(shortReport("I was halfway.\n\n- x")).toBe("I was halfway.; x");
  const cut = shortReport("a ".repeat(900)).split("\n");
  expect(cut[0].length).toBeLessThanOrEqual(500);
  expect(cut[0]).toEndWith("…");
  expect(cut[1]).toBe(FULL);
  // Empty lines between the items don't end a part.
  expect(shortReport("Done:\n- a\n\n- b\n\nLeft:\n- commit nothing\n\n- DO NOT push: migration half applied")).toBe("Done: a; b\nLeft: commit nothing; DO NOT push: migration half applied");
  // What isn't in the two parts is never left out without a word.
  expect(shortReport("Left:\n- a\n\nDO NOT push")).toBe(`Left: a\n${FULL}`);
  expect(shortReport(`Left: ${"x ".repeat(400)}`)).toMatch(/…\n… The full report/);
  for (const h of ["## Done\nparser\n\n## Left\n\ntests", "## Done:\n- parser\n## Left:\n- tests", "**Done**\n- parser\n\n**Left**\n- tests", "Done: parser. Left: tests"]) expect(shortReport(h).replace(".", "")).toBe("Done: parser\nLeft: tests");
  expect(shortReport("Left: לבדוק build v2 ואז לעדכן")).toBe("Left: \u2068לבדוק build v2 ואז לעדכן\u2069"); // in its own direction
  expect(shortReport("## Summary\nAll fine")).toBe("Summary All fine");
});

test("the last message names each job with something left, and says how many more there are", async () => {
  const { allClosedText } = await import("../heading-out");
  const item = (n: number, o: object): any => ({ id: `${n}`, channelId: "c", chat: "#shop", agentId: "leo", kind: "job", jobId: `j${n}`, what: `Job j${n}: Task ${n}`, where: "Left: more.", state: "paused", ...o });
  const many = allClosedText([...Array.from({ length: 13 }, (_, n) => item(n, {})), item(13, { state: "failed", where: "no network" })]);
  expect(many.match(/^- /gm)).toHaveLength(10);
  expect(many.split("\n")[3]).toBe("- Leo in #shop: **j13** (Task 13) failed before it could stop: no network"); // never among the ones not named
  expect(many).toContain("And 4 more: the Heading out list in Harmonia has them all.");
  expect(allClosedText([item(1, { state: "done", where: "Done: it.\nLeft: nothing." })])).toBe("Everything is closed and saved. It's safe to close Harmonia.\n\n1 job had finished.");
  expect(allClosedText([item(1, { state: "done", where: "Left: nothing is pushed." })])).toContain("Left: nothing is pushed.");
  expect(allClosedText([item(1, { needs: ["Bash(git push)"] })])).toContain("**j1** (Task 1). It needs your OK for Bash(git push): the card is in that chat. Left: more.");
  expect(allClosedText([{ ...item(1, { state: "cut" }), kind: "reply" }])).toContain("1 wasn't saved. It's safe to close Harmonia.\n\nWhat's left:\n- Leo in #shop: a reply was cut off before the end.");
});

test("a finished job whose report says anything that isn't clearly done or left is named, with its card to read", async () => {
  const { allClosedText } = await import("../heading-out");
  const item = (where: string, n = 1): any => ({ id: `${n}`, channelId: "c", chat: "#shop", agentId: "leo", kind: "job", jobId: `j${n}`, what: `Job j${n}: Task`, where, state: "done" });
  const says = (where: string) => allClosedText([item(where)]);
  for (const where of [
    "Done: the script.\nLeft: nothing.\n\nWARNING: DO NOT push, it's half applied",
    "Done: the script.\nWARNING: DO NOT push\nLeft: nothing.",
    "Done: the script. WARNING: DO NOT push\nLeft: nothing.",
    "- Done: the script\n- DO NOT push\n- Left: nothing",
    "Done:\n- the script\n- Still left: DO NOT push",
    "Done: the parser.\nStill left: deploy. DO NOT push before that.",
    "Done: the parser.\nLeft - DO NOT push",
    "Done: the parser.\nLeft (for you): DO NOT push",
    "## Done\nthe parser\n## Left: Nothing\n## Warning\nDO NOT push",
    "The parser works. DO NOT push",
    "בוצע: הפרסר.\nנשאר: DO NOT push! המיגרציה רצה רק חצי.",
  ]) {
    const text = says(where);
    expect(text).toContain("- Leo in #shop: **j1** (Task). ");
    expect(text).toContain("DO NOT push");
    expect(text).toEndWith("Read the full report on its card.");
    expect(text).not.toContain("had finished");
  }
  expect(says("Done: the parser.\nStill left: deploy")).toContain("Its report also says: Still left: deploy. Read the full report on its card.");
  // Left has something, and there's more: both are said.
  expect(says("Left: tests.\n\nDO NOT push")).toEndWith("Left: tests. Read the full report on its card.");
  for (const where of ["Done: the parser.\nLeft: nothing.", "Done:\n- the parser\n- its tests\n\nLeft:\n- Nothing", "Done: the parser,\n  and its tests\nLeft: none"]) expect(says(where)).toEndWith("1 job had finished.");
  // They count in "And N more", not as finished.
  expect(allClosedText(Array.from({ length: 12 }, (_, n) => item("All good", n)))).toEndWith("And 2 more: the Heading out list in Harmonia has them all.");
});

test("each item of a list with Hebrew in it keeps its own direction", async () => {
  const { shortReport } = await import("../heading-out");
  expect(shortReport("Left:\n- לפתוח PR ל-`main`\n- Merge only after QA (Murphy) says yes.")).toBe("Left: \u2068לפתוח PR ל-`main`\u2069; Merge only after QA (Murphy) says yes.");
  expect(shortReport("Left:\n1. לפתוח PR\n2. Merge it")).toBe("Left: \u20681. לפתוח PR\u2069; 2. Merge it");
});

test("a job that was cut off says why: the time ran out, you sent the list, or Harmonia closed", async () => {
  const cut = async (stop: (t: any) => void) => {
    clean();
    const t = team();
    const ch = createChannel("out-why", tmp);
    fakeRun(t, ch, "leo", "One");
    t.headOut(ch.id);
    stop(t);
    t.jobRuns.clear();
    t.saveOut();
    if (t.closing) team().resumeAfterRestart();
    return notes(ch.id).find((m) => m.meta!.outNote!.step === "closed")!.text;
  };
  expect(await cut((t) => t.cutSaving("time"))).toContain("didn't stop in time");
  expect(await cut((t) => t.sendStopped(dmOf("emily") ?? createChannel("dm emily", tmp, "emily")))).toContain("was stopped when you sent the list, before it could report. It had only just started.");
  expect(await cut((t) => t.closeForRestart())).toContain("was stopped because Harmonia closed, before it could report.");
  expect(await cut((t) => (t.cutSaving("time"), t.closeForRestart()))).toContain("didn't stop in time"); // it had run out before that
});

test("the last step is the newest one: a tool call after the last words, what was saved before a kill, never an earlier run's", () => {
  const t = team();
  const ch = createChannel("out-step", tmp);
  const job = fakeRun(t, ch, "leo", "One") as any;
  job.lastText = "From the run before.";
  expect(t.lastStep(job)).toBe("Had only just started. Before that: From the run before.");
  t.headOut(ch.id);
  job.lastText = "I'll read the config.";
  t.logStep(job, `said: ${job.lastText}`);
  expect(file().items[0].where).toBe("I'll read the config.");
  job.activity = "Bash: git push";
  t.logStep(job, 'ran Bash: {"command":"git push"}');
  t.logStep(job, "result: ok");
  expect(file().items[0].where).toBe("Last seen: Bash: git push");
  // Killed, with newer words in the channel's file than in the list.
  job.lastText = "Applying the migration.";
  const next = team();
  next.resumeAfterRestart();
  expect(notes(ch.id)[1].text).toBe("**j1** (One) was stopped because Harmonia closed, before it could report. The last step I know of: Applying the migration.");
});

test("a job that still needs your OK says so when it's closed, and one that only said FINISHED shows no old step", async () => {
  const t = team();
  const ch = createChannel("out-say-ok", tmp);
  t.startJob(ch, "murphy", { title: "Asks", brief: "stub-slow\n[x] stub-permission: Bash git push" });
  await until(() => working(ch));
  t.headOut(ch.id);
  await until(() => steps(ch.id).length === 3);
  for (const n of notes(ch.id).slice(1)) expect(n.text).toContain("It needs your OK for Bash(git push): the card is in");

  const { closedText, noWords } = await import("../heading-out");
  const job = fakeRun(t, ch, "leo", "Quiet") as any;
  t.out = { on: false, items: [] };
  t.headOut(ch.id);
  const item = { ...t.out.items.find((i: any) => i.jobId === job.id), state: "done", where: noWords(true) };
  expect(closedText([item])).toBe("**j2** (Quiet) is closed, and had ended by itself.\nIt said it's finished, and nothing more.");
}, 20_000);
