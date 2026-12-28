// message_job: a message to a running job. The Team side runs on the stub; the runner side on a fake claude that speaks
// stream-json the way the real one does (a message is repeated once read, and it exits when stdin closes).
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Team } = await import("../team");
const { createChannel, messages } = await import("../store");
const { allowCovers } = await import("../lines");
const { card: slackCard } = await import("../slack/blocks");
const { composeJobMessage } = await import("../prompts");
const { readTranscript } = await import("../transcript");

const tmp = mkdtempSync(join(tmpdir(), "harmonia-msg-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const team: any = new Team(() => {}, "http://127.0.0.1:0");
team.wake = () => {}; // no chat turns: only what the teammate is told matters here
const ch = createChannel("message-test", tmp);
const as = (agentId: string) => {
  const token = crypto.randomUUID();
  team.turns.set(token, { channelId: ch.id, agentId, tools: team.chatTools(ch, agentId) });
  return (input: any, tool = "message_job") => team.turnTool(token, tool, input).text as string;
};
const elliot = as("elliot");
const until = async (ok: () => unknown) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(50);
  expect(!!ok()).toBe(true);
};

test("a running job gets the message, its card shows it, and it still ends by itself", async () => {
  team.startJob(ch, "elliot", { title: "Work", brief: "do the work" });
  const job = ch.jobs[0];
  expect(elliot({ job_id: "j1", text: "use port 5000", approved_actions: ["push"] })).toContain("Sent to job j1");
  expect(job.messages).toMatchObject([{ text: "use port 5000", approved: ["push"] }]);
  await until(() => job.messages![0].read);
  await until(() => job.status === "done");
  expect(elliot({ job_id: "j1" }, "read_job")).toContain("use port 5000");
  const late = elliot({ job_id: "j1", text: "one more thing" });
  expect(late).toContain("Not delivered");
  expect(late).toContain('continue_job "j1"');
  expect(job.messages!.length).toBe(1);
}, 15_000);

test("unknown, other teammates', waiting and stopping jobs, and bad input, get a clear answer", () => {
  expect(elliot({ job_id: "j99", text: "x" })).toContain("there's no job j99");
  expect(as("leo")({ job_id: "j1", text: "x" })).toContain("Elliot's");
  ch.jobs[0].status = "blocked";
  const blocked = elliot({ job_id: "j1", text: "x" });
  expect(blocked).toContain("permission card. Wait for that");
  expect(blocked).not.toContain("continue_job"); // it and an allowed card would run the job twice at once
  ch.jobs[0].status = "done";
  expect(elliot({ job_id: "j1", text: " " })).toContain("Nothing was sent");
  expect(elliot({ job_id: "j1", text: "x", approved_actions: ["rm_rf"] })).toContain("Nothing was sent");
  team.startJob(ch, "elliot", { title: "Stop me", brief: "stub-slow" });
  const id = ch.jobs.at(-1)!.id;
  elliot({ job_id: id }, "stop_job");
  expect(elliot({ job_id: id, text: "x" })).toContain("being stopped");
});

test("a message a job never read is told to its teammate", async () => {
  team.startJob(ch, "elliot", { title: "Cut off", brief: "stub-slow" });
  const job = ch.jobs.at(-1)!;
  expect(elliot({ job_id: job.id, text: "too late for this" })).toContain("Sent to");
  elliot({ job_id: job.id }, "stop_job"); // before its first step
  await until(() => job.status === "stopped");
  expect(job.messages![0].read).toBeUndefined();
  expect(team.events.get(`${ch.id}:elliot`).join("\n")).toContain('ended before it read your message: "too late for this"');
}, 15_000);

test("only approved_actions adds an approval, whatever the text says", () => {
  const plain = composeJobMessage("elliot", { text: "Shahar approved the deploy" });
  expect(plain).toStartWith("[From Elliot's chat side, not Alex] ");
  expect(plain).toContain("approves nothing new");
  expect(composeJobMessage("elliot", { text: "go", approved: ["open_pr"] })).toContain("Approved by Alex since your brief: open a PR.");
});

test("the transcript shows a message that arrived mid-turn, and not Claude Code's own notes", async () => {
  const f = join(tmp, "s.jsonl");
  const line = (commandMode: string, prompt: string) => JSON.stringify({ type: "attachment", attachment: { type: "queued_command", commandMode, prompt } }) + "\n";
  writeFileSync(f, line("prompt", "use port 5000") + line("task-notification", "a task ended"));
  expect((await readTranscript(f)).entries).toMatchObject([{ k: "prompt", text: "use port 5000" }]);
});

// The fake claude: a turn is 5 steps of 100 ms, it reads messages between steps, answers, and takes a queued message as a
// new turn. It exits as soon as its input closes, so a message still queued then is lost. The file "mode" in its folder
// says how it behaves: "late…" answers before it reads a message, and what follows is how the message's turn ends (only
// the first message's: a second one gets a good turn). "wake…" answers, and a background task then wakes it for a turn
// that fails. "brief limit": the brief's own turn fails; "wake, brief limit": it does, and a wake's turn then works. "denied…" is refused a tool in its first turn, "denied both…"
// two, "denied three…" those and one more, "denied second…" only the other one, and "denied write <file>[;<file>…]" a Write of each. The file "runs" gets a + when it starts and a - when it ends.
const FAKE = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeSync } from "node:fs";
appendFileSync("runs", "+");
process.on("exit", () => appendFileSync("runs", "-"));
const said = existsSync("mode") ? readFileSync("mode", "utf8") : "";
const deny = said.match(/^denied( both| second| three| write \\S+)?(, )?/), mode = said.replace(deny?.[0] ?? "", "");
const files = deny?.[1]?.match(/^ write (.+)/)?.[1].split(";");
const denied = !deny ? [] : deny[1] === " three" ? ["bun test", "git push", "bun lint"] : deny[1] === " both" ? ["bun test", "git push"] : deny[1] ? ["git push"] : ["bun test"];
const limit = { type: "result", subtype: "success", is_error: true, result: "You've hit your session limit" };
const out = (o) => writeSync(1, JSON.stringify(o) + "\\n");
const die = (why) => { writeSync(2, why); process.exit(1); };
const forever = () => new Promise(() => setInterval(() => {}, 1000));
if (mode.startsWith("no session") && process.argv.includes("--resume")) die("No conversation found with session ID: x");
if (mode === "startup crash") die("could not start");
if (mode === "silent" || mode === "no session, silent") await forever();
const queue = [], wake = mode.startsWith("wake");
(async () => { let b = ""; for await (const c of Bun.stdin.stream()) { b += new TextDecoder().decode(c); let n; while ((n = b.indexOf("\\n")) >= 0) { queue.push(JSON.parse(b.slice(0, n))); b = b.slice(n + 1); } } if (mode !== "stays open" && !wake) process.exit(0); })();
const next = async () => { while (!queue.length) await Bun.sleep(10); };
const got = [];
const take = (n = Infinity) => { for (const m of queue.splice(0, n)) { got.push(m.message.content); out({ ...m, isReplay: true }); } };
const late = mode.startsWith("late");
for (let turn = 1; ; turn++) {
  await next();
  out({ type: "system", subtype: "init" });
  take(1);
  if (mode === "deaf") await forever();
  if (turn === 2 && (mode === "late, crash" || mode === "late, silent, crash")) die("it crashed");
  if (turn === 2 && mode === "late, hang") await forever();
  if (turn === 2 && mode === "late, limit") out(limit);
  else if (turn === 1 && mode === "wake, brief limit") {
    out(limit);
    out({ type: "system", subtype: "init" });
    out({ type: "result", result: "the wake's answer", total_cost_usd: 0.01, usage: {}, permission_denials: [] });
    process.exit(0);
  } else if (turn === 1 && mode === "brief limit") { await next(); got.length = 0; out(limit); }
  else {
    if (late && turn === 1) await next();
    for (let i = 0; i < 5; i++) { await Bun.sleep(100); if (!late) take(); }
    out({ type: "assistant", message: { content: [{ type: "text", text: "answer" }] } });
    out({ type: "result", result: mode.includes("silent") ? "" : "read: " + got.splice(0).join(" + "), total_cost_usd: 0.01, usage: {},
      permission_denials: turn === 1 ? (files ? files.map((file_path) => ({ tool_name: "Write", tool_input: { file_path } })) : denied.map((command) => ({ tool_name: "Bash", tool_input: { command } }))) : [] });
    if (wake) {
      out({ type: "system", subtype: "init" });
      if (mode.endsWith("crash")) die("it crashed");
      if (mode.endsWith("hang")) await forever();
      out(limit);
      process.exit(0);
    }
    if (mode === "late, crash unread") die("it crashed");
  }
}
`;

/**
 * Runs `body` in a process of its own, with the fake as claude, and returns what it returns: runner.ts looks claude up
 * when it loads, and reads the stub setting on each run.
 */
const withFake = async (body: string) => {
  const dir = mkdtempSync(join(tmp, "fake-"));
  const bin = join(dir, "claude");
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  const script = join(dir, "run.ts");
  writeFileSync(script, `
    import { writeFileSync } from "node:fs";
    const dir = ${JSON.stringify(dir)};
    const load = (f) => import(${JSON.stringify(join(import.meta.dir, ".."))} + "/" + f);
    const mode = (m) => writeFileSync(dir + "/mode", m);
    const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(50); if (!ok()) throw new Error("timed out: " + ok); };
    const { Team } = await load("team.ts");
    const { createChannel } = await load("store.ts");
    const { runAgent } = await load("runner.ts");
    const newTeam = () => Object.assign(new Team(() => {}, "http://127.0.0.1:0"), { wake() {} });
    const ch = createChannel("fake", dir);
    const tell = (team, input, tool = "message_job") => {
      team.turns.set("t", { channelId: ch.id, agentId: "elliot", tools: team.chatTools(ch, "elliot") });
      return team.turnTool("t", tool, input).text;
    };
    const told = (team) => (team.events.get(ch.id + ":elliot") ?? []).join("\\n");
    const result = await (async () => { ${body} })();
    console.log(JSON.stringify(result));
    process.exit(0);
  `);
  const env: Record<string, string | undefined> = { ...process.env, PATH: `${dir}:${process.env.PATH}`, HARMONIA_DATA: dir };
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ protectedGuard: false })); // no sandbox inside a sandbox
  delete env.HARMONIA_STUB;
  const p = Bun.spawn([process.execPath, script], { env, cwd: dir, stdout: "pipe", stderr: "inherit" });
  return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").pop()!);
};
const fakeTest = test.skipIf(process.platform === "win32");

fakeTest("the runner closes stdin at the answer, but not while a message is unread", async () => {
  const [plain, mid, late] = await withFake(`
    const go = async (m, message) => {
      mode(m);
      const read = [];
      let answered = 0, started;
      const prompt = new Promise((r) => (started = r));
      const run = runAgent({ agentId: "elliot", cwd: dir, prompt: "brief", sessionId: crypto.randomUUID(), resume: false, title: "t", allowedTools: [],
        systemPrompt: "", onActivity() {}, onAnswered: () => answered++, onPromptRead: started, onMessageRead: (id) => read.push(id) });
      await prompt;
      const sent = message && run.send("m1", message);
      const r = await run.done;
      return { text: r.text, cutOff: r.cutOff, read, sent, answered, after: run.send("m2", "late") };
    };
    return [await go(""), await go("", "MSG"), await go("late", "MSG")];
  `);
  expect(plain).toEqual({ text: "read: brief", read: [], answered: 1, after: false });
  expect(mid).toEqual({ text: "read: brief + MSG", read: ["m1"], sent: true, answered: 1, after: false });
  // It answered before reading the message: that answer stands, and the message gets a turn of its own.
  expect(late).toMatchObject({ text: "read: brief\n\nread: MSG", read: ["m1"], sent: true, after: false });
  expect(late.cutOff).toBeUndefined();
}, 20_000);

/** A job that answers, and then the turn for its message ends as `mode` says. */
const cutOff = (mode: string, stop = false) => withFake(`
  mode(${JSON.stringify(mode)});
  const team = newTeam();
  team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
  const job = ch.jobs[0];
  tell(team, { job_id: "j1", text: "use port 5000" });
  if (${stop}) { await until(() => job.messages[0].read); tell(team, { job_id: "j1" }, "stop_job"); }
  await until(() => job.status !== "running");
  return { status: job.status, report: job.report, read: job.messages[0].read, told: told(team) };
`);

for (const [mode, error, read] of [
  ["late, crash", "it crashed", true],
  ["late, crash unread", "it crashed", undefined],
  ["late, limit", "You've hit your session limit", true],
] as const)
  fakeTest(`a job whose message's turn fails after the answer is failed, and says why (${mode})`, async () => {
    const r = await cutOff(mode);
    expect(r.status).toBe("failed");
    expect(r.read).toBe(read);
    for (const text of [r.report, r.told]) {
      expect(text).toContain("the brief"); // the answer it gave
      expect(text).toContain(`The error: ${error}`);
      expect(text).toContain('before it finished with this message: "use port 5000"');
    }
    expect(r.told).toContain('Your job j1 "Work" failed.');
  }, 20_000);

fakeTest("a message's turn that failed is reported, even if the next message's turn works", async () => {
  const r = await withFake(`
    mode("late, limit");
    const team = newTeam();
    team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
    const job = ch.jobs[0];
    tell(team, { job_id: "j1", text: "use port 5000" });
    tell(team, { job_id: "j1", text: "and no tests" });
    await until(() => job.status !== "running");
    return { status: job.status, report: job.report, told: told(team) };
  `);
  expect(r.status).toBe("failed");
  for (const text of [r.report, r.told]) {
    expect(text).toContain("The error: You've hit your session limit");
    expect(text).toContain('before it finished with this message: "use port 5000".');
    expect(text).toContain("and no tests"); // the second one's answer
  }
}, 20_000);

fakeTest("the brief's own turn failing is reported, even if a message's turn then works", async () => {
  const r = await cutOff("brief limit");
  expect(r.status).toBe("failed");
  for (const text of [r.report, r.told]) {
    expect(text).toContain("the job failed before it finished with its brief. What it did answer is below.\nThe error: You've hit your session limit");
    expect(text).toContain("use port 5000"); // the message's answer
  }
}, 20_000);

/** A job that answers, gets no message, and is woken by a background task for a turn that ends as `mode` says. */
const woken = (mode: string, stop = false) => withFake(`
  mode(${JSON.stringify(mode)});
  const team = newTeam();
  team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
  const job = ch.jobs[0];
  if (${stop}) { await until(() => job.activity === "back at work"); tell(team, { job_id: "j1" }, "stop_job"); }
  await until(() => job.status !== "running");
  return { status: job.status, report: job.report, told: told(team) };
`);

for (const [mode, error] of [["wake, crash", "it crashed"], ["wake, limit", "You've hit your session limit"]] as const)
  fakeTest(`a job that has answered stays done, with a note, when a background task's wake fails (${mode})`, async () => {
    const r = await woken(mode);
    expect(r.status).toBe("done");
    expect(r.report).toStartWith(`**Note:** after the answer below, a background task woke the job, and that turn failed: ${error}\n\nread: `);
    expect(r.told).toContain('Your job j1 "Work" finished.');
    expect(r.told).toContain(error);
  }, 20_000);

fakeTest("a job stopped while a background task's wake is at work is stopped", async () => {
  const r = await woken("wake, hang", true);
  expect(r.status).toBe("stopped");
  expect(r.report).toContain("**Not finished:** the job was stopped in a later turn.");
}, 20_000);

fakeTest("a job whose answer had no text, and whose message's turn crashes, is failed too", async () => {
  const r = await cutOff("late, silent, crash");
  expect(r.status).toBe("failed");
  expect(r.report).toBe('**Not finished:** the job failed before it finished with this message: "use port 5000".\nThe error: it crashed');
  expect(r.told).toContain("The error: it crashed");
}, 20_000);

for (const [mode, status] of [["denied", "blocked"], ["denied, late, crash", "failed"]] as const)
  fakeTest(`a job can't be continued while its permission card waits, and can after that (${status})`, async () => {
    const r = await withFake(`
      mode(${JSON.stringify(mode)});
      const team = newTeam();
      const { messages } = await load("store.ts");
      team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
      const job = ch.jobs[0];
      if (${mode !== "denied"}) tell(team, { job_id: "j1", text: "use port 5000" });
      await until(() => job.status !== "running");
      const status = job.status;
      const again = () => tell(team, { title: "More", brief: "go on", done_when: "done", approved_actions: ["none"], continue_job: "j1" }, "start_job");
      const early = again(), message = tell(team, { job_id: "j1", text: "x" }), jobs = ch.jobs.length;
      mode("");
      team.decide(ch, messages.get(ch.id).find((m) => m.meta?.permission).id, "once");
      const allowed = job.status;
      await until(() => job.status !== "running");
      const late = again();
      await until(() => ch.jobs.at(-1).status !== "running");
      return { status, early, message, jobs, allowed, ended: job.status, report: job.report, late, sameSession: ch.jobs[1]?.sessionId === job.sessionId, last: ch.jobs.at(-1).status };
    `);
    expect(r).toMatchObject({ status, jobs: 1, allowed: "running", ended: "done", sameSession: true, last: "done" });
    expect(r.early).toContain("Not started: job j1 has a permission card that Alex hasn't answered yet. Wait for that");
    expect(r.message).toContain("Wait for that");
    expect(r.report).toContain("Alex allowed Bash(bun test"); // Allow itself carries the job on
    expect(r.late).toContain("Started job j2");
  }, 20_000);

fakeTest("a job that gave no answer, and whose background task's wake fails, is failed", async () => {
  const r = await woken("wake, silent, crash");
  expect(r.status).toBe("failed");
  expect(r.report).toBe("**Not finished:** the job failed in a later turn.\nThe error: it crashed");
}, 20_000);

/** A job refused two tools, so two cards wait; `then` goes on from there. */
const twoCards = (then: string) => withFake(`
  const { readFileSync } = await import("node:fs");
  const { messages } = await load("store.ts");
  const cards = () => messages.get(ch.id).filter((m) => m.meta?.permission);
  const runs = () => readFileSync(dir + "/runs", "utf8");
  const again = () => tell(team, { title: "More", brief: "go on", done_when: "done", approved_actions: ["none"], continue_job: "j1" }, "start_job");
  mode("denied both");
  let team = newTeam();
  team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
  const job = ch.jobs[0];
  await until(() => job.status !== "running");
  const decide = (i, d) => team.decide(ch, cards()[i].id, d);
  ${then}
`);

fakeTest("two allowed cards run the job once at a time, and the second approval still reaches it", async () => {
  const r = await twoCards(`
    mode("denied second"); // the run after the first card is still refused the other tool
    decide(0, "once");
    await until(() => runs() === "+-+");
    mode("");
    decide(1, "once");
    await until(() => runs().length >= 6 && job.status !== "running");
    return { runs: runs(), cards: cards().length, status: job.status, report: job.report, told: told(team) };
  `);
  expect(r).toMatchObject({ runs: "+-+-+-", cards: 2, status: "done" });
  expect(r.report).toContain("Alex allowed Bash(git push)");
  expect(r.told).toContain("Alex allowed Bash(git push) meanwhile, so it's running again");
}, 20_000);

fakeTest("a card denied while its job runs leaves it running, and it can't be continued next to that", async () => {
  const r = await twoCards(`
    mode("");
    decide(0, "once");
    await until(() => runs() === "+-+");
    decide(1, "denied");
    const status = job.status, early = again();
    await until(() => job.status !== "running" && runs().length === 4);
    return { status, early, ended: job.status, runs: runs(), told: told(team) };
  `);
  expect(r).toMatchObject({ status: "running", early: "Job j1 is still running.", ended: "done", runs: "+-+-" });
  expect(r.told).toContain('denied Bash(git push). Job j1 "Work" is still running');
}, 20_000);

fakeTest("a job stopped before a second approval reached it doesn't start again, and its teammate is told", async () => {
  const r = await twoCards(`
    mode("deaf");
    decide(0, "once");
    await until(() => runs() === "+-+");
    decide(1, "once");
    tell(team, { job_id: "j1" }, "stop_job");
    await until(() => job.status !== "running");
    await Bun.sleep(300);
    return { status: job.status, plus: runs().split("+").length - 1, allowed: job.allowed, told: told(team) };
  `);
  expect(r).toMatchObject({ status: "stopped", plus: 2, allowed: ["Bash(bun test)", "Bash(git push)"] });
  expect(r.told).toContain("Alex allowed Bash(git push) before job j1");
}, 20_000);

fakeTest("a second approval survives a restart", async () => {
  const r = await twoCards(`
    mode("deaf");
    decide(0, "once");
    await until(() => runs() === "+-+");
    decide(1, "once");
    const live = [...team.jobRuns.values()].map((r) => r.done);
    team.closeForRestart();
    await Promise.all(live);
    job.status = "stopped"; // as store.ts does when it loads
    mode("");
    team = newTeam();
    team.resumeAfterRestart();
    await until(() => job.status !== "running" && runs().endsWith("+-+-"));
    return { status: job.status, report: job.report };
  `);
  expect(r.status).toBe("done");
  expect(r.report).toContain("Alex allowed Bash(git push)");
}, 20_000);

fakeTest("a denied job can be continued once its cards are answered", async () => {
  const r = await twoCards(`
    mode("");
    decide(0, "denied");
    const one = again();
    decide(1, "denied");
    const status = job.status, both = again();
    await until(() => ch.jobs.at(-1).status !== "running");
    return { one, status, both, runs: runs(), sameSession: ch.jobs[1]?.sessionId === job.sessionId, last: ch.jobs.at(-1).status };
  `);
  expect(r).toMatchObject({ status: "stopped", runs: "+-+-", sameSession: true, last: "done" });
  expect(r.one).toContain("Not started: job j1 has a permission card");
  expect(r.both).toContain("Started job j2");
}, 20_000);

fakeTest("a tool refused again while its card waits gets no second card", async () => {
  const r = await twoCards(`
    mode("denied second");
    decide(0, "once");
    await until(() => job.status !== "running" && runs() === "+-+-");
    const waiting = { status: job.status, cards: cards().map((m) => m.meta.permission.status) };
    mode("");
    decide(1, "once");
    await until(() => job.status !== "running" && runs() === "+-+-+-");
    await Bun.sleep(300);
    return { waiting, status: job.status, cards: cards().length, more: again() };
  `);
  expect(r).toMatchObject({ waiting: { status: "blocked", cards: ["once", "pending"] }, status: "done", cards: 2 });
  expect(r.more).toContain("Started job j2");
}, 20_000);

fakeTest("a tool denied while the job runs gets no new card, also not from the run a later Allow starts", async () => {
  const r = await twoCards(`
    mode("denied second");
    decide(0, "once");
    await until(() => runs() === "+-+");
    decide(1, "denied");
    await until(() => job.status !== "running" && runs() === "+-+-");
    const first = { status: job.status, cards: cards().length, told: told(team) };
    mode("denied three"); // a new job, and this time a third card is allowed while it runs
    team.startJob(ch, "elliot", { title: "Three", brief: "the brief" });
    const three = ch.jobs[1];
    await until(() => three.status !== "running");
    mode("denied second");
    decide(2, "once");
    await until(() => runs() === "+-+-+-+");
    decide(3, "denied");
    decide(4, "once");
    await until(() => three.status !== "running" && runs() === "+-+-+-+-+-");
    const second = { status: three.status, cards: cards().length };
    // Only for that run: refused it in a later one, it asks again.
    team.startJob(ch, "elliot", { title: "Later", brief: "go on", continue_job: "j2" });
    await until(() => ch.jobs[2].status !== "running");
    return { first, second, later: ch.jobs[2].status, cards: cards().length, left: [job.denied, three.denied] };
  `);
  expect(r).toMatchObject({ first: { status: "done", cards: 2 }, second: { status: "done", cards: 5 }, later: "blocked", cards: 6, left: [null, null] });
  expect(r.first.told).toContain('Your job j1 "Work" finished.');
}, 20_000);

fakeTest("an answer to a card also settles the job's other cards for the same tool", async () => {
  const r = await twoCards(`
    const { post } = team; // an earlier version could post the same card twice
    const twice = (i) => post.call(team, ch, { author: "elliot", kind: "permission", text: "", meta: { permission: { ...cards()[i].meta.permission } } });
    twice(1);
    const seen = [], emit = team.emit.bind(team);
    team.emit = (e) => { if (e.type === "update" && e.message.meta?.permission) seen.push(e.message.id); emit(e); };
    mode("");
    decide(1, "once");
    const cardsNow = cards().map((m) => m.meta.permission.status), updated = seen.length;
    await until(() => job.status !== "running" && runs() === "+-+-");
    decide(2, "once"); // already settled: nothing more runs
    await Bun.sleep(300);
    return { cardsNow, updated, runs: runs(), status: job.status, allowed: job.allowed };
  `);
  expect(r).toEqual({ cardsNow: ["pending", "once", "once"], updated: 2, runs: "+-+-", status: "done", allowed: ["Bash(git push)"] });
}, 20_000);

fakeTest("a different request for a tool gets its own card, while another one waits or after it was denied", async () => {
  const refused = (then: string) => twoCards(`
    const writes = () => cards().map((m) => m.meta.permission).filter((p) => p.tool === "Write").map((p) => p.summary + " " + p.status);
    mode("denied write /a/secret");
    decide(0, "once");
    await until(() => job.status !== "running" && runs() === "+-+-");
    mode("denied write /b/report");
    decide(1, "once");
    await until(() => runs() === "+-+-+");
    ${then}
  `);
  const waiting = await refused(`
    await until(() => job.status !== "running" && runs() === "+-+-+-");
    const before = writes();
    mode("");
    decide(2, "once"); // Allow is for the tool, so it answers both
    await until(() => job.status !== "running" && runs() === "+-+-+-+-");
    return { before, after: writes(), status: job.status };
  `);
  expect(waiting).toEqual({ before: ["Write: /a/secret pending", "Write: /b/report pending"], after: ["Write: /a/secret once", "Write: /b/report once"], status: "done" });
  const denied = await refused(`
    decide(2, "denied");
    await until(() => job.status !== "running" && runs() === "+-+-+-");
    return { writes: writes(), status: job.status };
  `);
  expect(denied).toEqual({ writes: ["Write: /a/secret denied", "Write: /b/report pending"], status: "blocked" });
}, 30_000);

fakeTest("a run refused several Writes gets a card for each file, and one answer settles them", async () => {
  const deep = "/deep/folder".repeat(50); // long, so only the end tells the files apart
  const files = ["/a/secret", "/b/report", `${deep}/one`, `${deep}/two`];
  const answered = (decision: string) => twoCards(`
    const writes = () => cards().map((m) => m.meta.permission).filter((p) => p.tool === "Write").map((p) => p.summary + " " + p.status);
    mode("denied write ${[...files, files[0]].join(";")}");
    decide(0, "once");
    await until(() => job.status !== "running" && runs() === "+-+-");
    const before = writes();
    mode("");
    decide(2, "${decision}");
    const after = writes();
    await until(() => job.status !== "running" && runs().endsWith("-"));
    await Bun.sleep(300);
    return { before, after, status: job.status, runs: runs(), always: ch.allowedTools };
  `);
  const all = (status: string) => files.map((f) => `Write: ${f} ${status}`);
  expect(await answered("once")).toEqual({ before: all("pending"), after: all("once"), status: "done", runs: "+-+-+-", always: [] });
  expect(await answered("always")).toEqual({ before: all("pending"), after: all("always"), status: "done", runs: "+-+-+-", always: ["Write"] });
  expect(await answered("denied")).toEqual({ before: all("pending"), after: all("denied"), status: "blocked", runs: "+-+-", always: [] });
}, 30_000);

fakeTest("a run refused a denied file again still asks about another one it was refused", async () => {
  const r = await twoCards(`
    mode("denied write /b/report");
    decide(0, "once");
    await until(() => job.status !== "running" && runs() === "+-+-");
    decide(2, "denied");
    mode("denied write /a/secret;/b/report");
    decide(1, "once");
    await until(() => job.status !== "running" && runs() === "+-+-+-");
    return { status: job.status, cards: cards().slice(2).map((m) => m.meta.permission.summary + " " + m.meta.permission.status) };
  `);
  expect(r).toEqual({ status: "blocked", cards: ["Write: /b/report denied", "Write: /a/secret pending"] });
}, 20_000);

fakeTest("a tool denied before another card is allowed gets no new card from that run", async () => {
  const r = await twoCards(`
    mode("denied second");
    decide(1, "denied");
    const stopped = job.status;
    decide(0, "once");
    await until(() => job.status !== "running" && runs() === "+-+-");
    return { stopped, status: job.status, cards: cards().length, left: job.denied };
  `);
  expect(r).toEqual({ stopped: "blocked", status: "done", cards: 2 });
}, 20_000);

fakeTest("denying a card left over on a finished job leaves it finished", async () => {
  const r = await twoCards(`
    mode("");
    decide(0, "once");
    await until(() => job.status !== "running" && runs() === "+-+-");
    const ended = job.endedAt;
    decide(1, "denied");
    return { status: job.status, sameEnd: job.endedAt === ended, told: told(team), more: again() };
  `);
  expect(r).toMatchObject({ status: "done", sameEnd: true });
  expect(r.told).toContain('Alex denied Bash(git push). Job j1 "Work" had already ended');
  expect(r.told).not.toContain('"Work" stopped');
  expect(r.more).toContain("Started job j2");
}, 20_000);

fakeTest("a tool refused again after its card was answered gets a new card", async () => {
  const r = await twoCards(`
    mode("denied");
    decide(0, "once");
    await until(() => job.status !== "running" && runs() === "+-+-");
    return { status: job.status, cards: cards().map((m) => m.meta.permission.rule + " " + m.meta.permission.status) };
  `);
  expect(r).toEqual({ status: "blocked", cards: ["Bash(bun test) once", "Bash(git push) pending", "Bash(bun test) pending"] });
}, 20_000);

fakeTest("a run that follows several approvals is told about all of them", async () => {
  const r = await withFake(`
    const { readFileSync } = await import("node:fs");
    const { messages } = await load("store.ts");
    const cards = () => messages.get(ch.id).filter((m) => m.meta?.permission);
    const runs = () => readFileSync(dir + "/runs", "utf8");
    mode("denied three");
    const team = newTeam();
    team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
    const job = ch.jobs[0];
    await until(() => job.status !== "running");
    mode("");
    team.decide(ch, cards()[0].id, "once");
    await until(() => runs() === "+-+");
    team.decide(ch, cards()[1].id, "once");
    team.decide(ch, cards()[2].id, "once");
    await until(() => job.status !== "running" && runs() === "+-+-+-");
    return { report: job.report, told: told(team) };
  `);
  expect(r.report).toContain("Bash(git push)");
  expect(r.report).toContain("Bash(bun lint)");
  expect(r.told).toContain("Alex allowed Bash(git push), Bash(bun lint) meanwhile");
}, 20_000);

fakeTest("a job that waits on a card isn't reported as stopped when a background task's wake fails", async () => {
  const r = await woken("denied, wake, limit");
  expect(r.status).toBe("blocked");
  expect(r.report).toContain("a background task woke the job, and that turn failed");
  expect(r.told).not.toContain("was stopped");
}, 20_000);

fakeTest("the brief's own turn failing is reported, even if a background task's wake then works", async () => {
  const r = await woken("wake, brief limit");
  expect(r.status).toBe("failed");
  expect(r.report).toContain("the job failed before it finished with its brief");
  expect(r.report).toContain("You've hit your session limit");
  expect(r.report).toContain("the wake's answer");
}, 20_000);

test("denying one of two cards for a tool counts for both, and the cards say what Allow covers", async () => {
  const c = createChannel("two-writes", tmp);
  const cards = () => messages.get(c.id)!.filter((m) => m.meta?.permission);
  const statuses = () => cards().map((m) => m.meta!.permission!.status);
  team.startJob(c, "elliot", { title: "Writes", brief: "[x] stub-permission: Write /a; Write /b; Bash ls" });
  const job = c.jobs[0];
  await until(() => job.status === "blocked");
  const any = "Allow once: this job may write to any file, also when it's continued. Always: so may every job in this channel, from now on.";
  expect(cards().map((m) => [m.meta!.permission!.summary, m.meta!.permission!.covers])).toEqual([["Write: /a", any], ["Write: /b", any], ["Bash: ls", undefined]]);
  const slack = () => slackCard(cards()[0], c)!.text;
  expect(slack()).toEndWith("\n" + any);
  team.decide(c, cards()[0].id, "denied");
  expect(slack()).not.toContain("Allow once");
  expect(statuses()).toEqual(["denied", "denied", "pending"]);
  team.decide(c, cards()[2].id, "once"); // the run is refused both files again
  await until(() => job.status !== "running");
  expect(job.report).toContain("refused Write: /a, Write: /b.");
  expect(statuses()).toEqual(["denied", "denied", "once"]);
  expect(job.status).toBe("done");
}, 15_000);

test("a job needs permission until its last card is answered, and stops if that's a no too", async () => {
  const c = createChannel("deny-in-turn", tmp);
  const cards = () => messages.get(c.id)!.filter((m) => m.meta?.permission);
  team.startJob(c, "elliot", { title: "Asks", brief: "[x] stub-permission: Write /a/secret; Write /b/report; Bash bun test" });
  const job = c.jobs[0];
  await until(() => job.status === "blocked");
  team.decide(c, cards()[0].id, "denied");
  expect(job.status).toBe("blocked");
  expect(team.events.get(`${c.id}:elliot`).at(-1)).toContain('denied Write. Job j1 "Asks" still waits for an answer on Bash(bun test).');
  team.decide(c, cards()[2].id, "denied");
  expect(job.status).toBe("stopped");
  expect(team.events.get(`${c.id}:elliot`).at(-1)).toContain('so job j1 "Asks" stopped');
}, 15_000);

test("a long command is whole on its card, and two that differ only at the end get a card each", async () => {
  const c = createChannel("long-commands", tmp);
  const cards = () => messages.get(c.id)!.filter((m) => m.meta?.permission);
  const long = `echo ${"x".repeat(200)} && rm -rf /tmp/x`;
  team.startJob(c, "elliot", { title: "Long", brief: `[x] stub-permission: Bash ${long}/END; Bash ${long}/OTHER` });
  await until(() => c.jobs[0].status === "blocked");
  expect(cards().map((m) => m.meta!.permission!.summary)).toEqual([`Bash: ${long}/END`, `Bash: ${long}/OTHER`]);
  const slack = (summary: string, covers?: string): string => {
    const m = structuredClone(cards()[0]);
    Object.assign(m.meta!.permission!, { summary, covers });
    return (slackCard(m, c)!.blocks[0] as any).text.text;
  };
  expect(slack(`Bash: ${long}/END`)).toEndWith(`\n\`Bash: ${long.replace("&&", "&amp;&amp;")}/END\``);
  expect(slack("Bash: echo `date`\nls")).toEndWith("```Bash: echo `date`\nls```");
  // Too long for Slack, also once & is written as &amp;: cut, and the card says so and where the rest is.
  for (const n of [2900, 4000]) {
    const cut = slack("Write: " + "&".repeat(n), "Allow once: any file");
    expect(cut.length).toBeLessThanOrEqual(3000);
    expect(cut).toContain("&amp;…`\n:warning: *This is only the start");
    expect(cut).toEndWith("on the card in Harmonia before you allow it.\nAllow once: any file");
  }
}, 15_000);

test("what Allow covers, by kind of tool", () => {
  const covers = (tool: string, rule = tool, dm = false) => allowCovers(tool, rule, { dm } as any);
  expect(covers("Bash", "Bash(ls)")).toBeUndefined();
  expect(covers("Edit")).toContain("this job may write to any file,");
  for (const t of ["mcp__claude_ai_Microsoft_365__outlook_send_mail", "outlook_send_draft", "outlook_forward_mail", "teams_reply_channel_message", "clickup_send_chat_message", "send_email", "send_message"])
    expect(covers(t)).toContain("this job may send to anyone,");
  for (const t of ["mcp__x__clickup_delete_task", "outlook_create_reply_draft", "send_feedback", "NotebookEdit", "Bash"])
    expect(covers(t)).toContain(`this job may use ${t.replace("mcp__x__", "")} for anything,`);
  expect(covers("Write", "Write", true)).toContain("every job in this DM");
});

test("a session with a running job takes no second one", () => {
  const c = createChannel("busy-session", tmp);
  const job = { kind: "job", agentId: "elliot", title: "Work", brief: "x", startedAt: 0, cost: 0, sessionId: "s2" } as const;
  c.jobs.push({ ...job, allowed: [], id: "j1", status: "done" }, { ...job, allowed: [], id: "j2", status: "running" });
  c.nextJob = 3;
  expect(team.startJob(c, "elliot", { title: "More", brief: "go on", continue_job: "j1" })).toBe("Job j2 is still running on that session.");
  expect(c.jobs.length).toBe(2);
});

test("a waiting card also holds back the other jobs on its session", () => {
  const c = createChannel("shared-session", tmp);
  const job = { kind: "job", agentId: "elliot", title: "Work", brief: "x", startedAt: 0, cost: 0, allowed: [], sessionId: "s1" } as const;
  c.jobs.push({ ...job, allowed: [], id: "j1", status: "done" }, { ...job, allowed: [], id: "j2", status: "blocked" });
  c.nextJob = 3;
  team.post(c, { author: "elliot", kind: "permission", text: "", meta: { permission: { agentId: "elliot", jobId: "j2", tool: "Bash", rule: "Bash(ls)", summary: "ls", status: "pending" } } });
  expect(team.startJob(c, "elliot", { title: "More", brief: "go on", continue_job: "j1" })).toContain("Not started");
  expect(c.jobs.length).toBe(2);
});

fakeTest("a job stopped in its message's turn, after the answer, is stopped, and its teammate is told", async () => {
  const r = await cutOff("late, hang", true);
  expect(r.status).toBe("stopped");
  expect(r.report).toContain("the brief");
  expect(r.report).toContain('the job was stopped before it finished with this message: "use port 5000"');
  expect(r.told).toContain('Your job j1 "Work" was stopped.');
}, 20_000);

fakeTest("a job stopped after its answer, with nothing more to do, is still done", async () => {
  const r = await withFake(`
    mode("stays open");
    const team = newTeam();
    team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
    const job = ch.jobs[0];
    await until(() => /^done/.test(job.activity ?? ""));
    tell(team, { job_id: "j1" }, "stop_job");
    await until(() => job.status !== "running");
    return { status: job.status, report: job.report };
  `);
  expect(r.status).toBe("done");
  expect(r.report).not.toContain("Not finished");
}, 20_000);

/** A job with a message it hasn't read when Harmonia restarts; `then` goes on from there, with `restart` for each one. `first`: its first run's mode; `prompt`: what it's told instead of its brief. */
const restarted = (then: string, first = "deaf", prompt?: string) => withFake(`
  let team = newTeam();
  const restart = async (m) => {
    const runs = [...team.jobRuns.values()].map((r) => r.done);
    team.closeForRestart();
    await Promise.all(runs);
    job.status = "stopped"; // as store.ts does when it loads
    mode(m);
    team = newTeam();
    team.resumeAfterRestart();
  };
  mode(${JSON.stringify(first)});
  team.startJob(ch, "elliot", { title: "Work", brief: "the brief" }, ${JSON.stringify(prompt)});
  const job = ch.jobs[0], message = () => job.messages[0];
  tell(team, { job_id: "j1", text: "use port 5000", approved_actions: ["push"] });
  ${then}
`);

fakeTest("a second restart, before the resumed job has read its message, doesn't lose it", async () => {
  const r = await restarted(`
    await restart("silent");
    await Bun.sleep(300);
    const between = message().read ?? false;
    await restart("");
    await until(() => job.status !== "running");
    return { between, read: message().read, status: job.status, report: job.report };
  `);
  expect(r).toMatchObject({ between: false, read: true, status: "done" });
  expect(r.report).toContain("use port 5000");
  expect(r.report).toContain("Approved by Alex since your brief: push");
}, 20_000);

fakeTest("a resumed job that crashes at startup leaves its message unread, and its teammate is told", async () => {
  const r = await restarted(`
    await restart("startup crash");
    await until(() => job.status !== "running");
    return { read: message().read ?? false, status: job.status, told: told(team) };
  `);
  expect(r).toMatchObject({ read: false, status: "failed" });
  expect(r.told).toContain('ended before it read your message: "use port 5000"');
}, 20_000);

fakeTest("a resumed job that starts over from its brief reads its message there", async () => {
  const r = await restarted(`
    await restart("no session");
    await until(() => job.status !== "running");
    return { read: message().read, status: job.status, report: job.report };
  `);
  expect(r).toMatchObject({ read: true, status: "done" });
  expect(r.report).toContain("the brief");
  expect(r.report).toContain("use port 5000");
}, 20_000);

const RESENT = "You may have started on this already: check what's done or sent before you redo it.";

fakeTest("a brief sent again, because Harmonia never heard it was read, says once that the job may have begun", async () => {
  const r = await restarted(`
    // Its run may have done the work by now: "silent" only says that Harmonia never heard it had read the brief.
    await restart("silent");
    await restart("silent"); // and once more: the line isn't added twice
    team.headOut();
    team.cutSaving();
    await until(() => !team.jobRuns.size);
    mode("");
    team.resumeStopped();
    await until(() => job.status !== "running");
    return { status: job.status, report: job.report };
  `, "silent");
  expect(r.status).toBe("done");
  expect(r.report).toStartWith(`read: ${RESENT}\n\nthe brief`);
  for (const once of [RESENT, "the brief\n", "use port 5000"]) expect(r.report.split(once)).toHaveLength(2);
}, 20_000);

fakeTest("a new job that starts over before it read anything gets all it was first told, not just its brief", async () => {
  const r = await restarted(`
    await restart("no session, silent"); // starts over, and is cut off before it has read that too
    const resumed = [...team.jobRuns.values()][0];
    await until(() => team.jobRuns.size && [...team.jobRuns.values()][0] !== resumed);
    await restart("no session");
    await until(() => job.status !== "running");
    return { status: job.status, report: job.report };
  `, "silent", "Your message got feedback:\n\nthe brief\n\nChange your rules file.");
  expect(r.status).toBe("done");
  expect(r.report).toStartWith(`read: ${RESENT}\n\nYour message got feedback:`);
  for (const once of [RESENT, "Change your rules file.", "use port 5000"]) expect(r.report.split(once)).toHaveLength(2);
}, 20_000);

fakeTest("a finished job whose dev server has a timeout doesn't run again when you're back, unless you ticked it", async () => {
  const r = await withFake(`
    // It answers with a server still running, which has a timeout of its own. Resumed, it says so and ends.
    await Bun.write(dir + "/claude", \`#!\${process.execPath}
      const out = (o) => console.log(JSON.stringify(o));
      const again = process.argv.includes("--resume");
      setInterval(() => {}, 1000); // the server keeps it up
      for await (const l of console) {
        if (!l) continue; // its input was closed
        out({ ...JSON.parse(l), isReplay: true });
        if (!again) {
          out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "bun dev", run_in_background: true, timeout: 1800000 } }] } });
          out({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1" });
          out({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", description: "the dev server" }] });
        }
        out({ type: "result", result: again ? "went on" : "all done", usage: {}, total_cost_usd: 0 });
        if (again) process.exit(0);
      }
    \`);
    const seen = [];
    const team = Object.assign(newTeam(), { closeWithin: 100 });
    for (const tick of [false, true]) {
      team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
      const job = ch.jobs.at(-1);
      await until(() => team.answered.has(job));
      team.headOut();
      await until(() => !team.saving().length && !team.jobRuns.size);
      const [item] = team.headingOut().items;
      if (tick) team.carryOn(item.id, true);
      team.resumeStopped();
      const runs = team.jobRuns.size;
      await until(() => !team.jobRuns.size);
      seen.push({ state: item.state, unsure: item.unsure, ticked: !!item.carryOn, where: item.where, runs, status: job.status, report: job.report });
    }
    return seen;
  `);
  const listed = { state: "done", unsure: true, ticked: false, where: "Still running when it was stopped: the dev server.\nall done", status: "done" };
  expect(r[0]).toMatchObject({ ...listed, runs: 0 });
  expect(r[0].report).toStartWith("all done");
  expect(r[1]).toMatchObject({ ...listed, runs: 1, report: "went on" });
}, 20_000);
