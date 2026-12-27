// message_job: a message to a running job. The Team side runs on the stub; the runner side on a fake claude that speaks
// stream-json the way the real one does (a message is repeated once read, and it exits when stdin closes).
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Team } = await import("../team");
const { createChannel } = await import("../store");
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
// the first message's: a second one gets a good turn). "denied…" is refused a tool in its first turn.
const FAKE = `#!${process.execPath}
import { existsSync, readFileSync, writeSync } from "node:fs";
const said = existsSync("mode") ? readFileSync("mode", "utf8") : "";
const denied = said.startsWith("denied"), mode = said.replace(/^denied,? ?/, "");
const out = (o) => writeSync(1, JSON.stringify(o) + "\\n");
const die = (why) => { writeSync(2, why); process.exit(1); };
const forever = () => new Promise(() => setInterval(() => {}, 1000));
if (mode === "no session" && process.argv.includes("--resume")) die("No conversation found with session ID: x");
if (mode === "startup crash") die("could not start");
if (mode === "silent") await forever();
const queue = [];
(async () => { let b = ""; for await (const c of Bun.stdin.stream()) { b += new TextDecoder().decode(c); let n; while ((n = b.indexOf("\\n")) >= 0) { queue.push(JSON.parse(b.slice(0, n))); b = b.slice(n + 1); } } if (mode !== "stays open") process.exit(0); })();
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
  if (turn === 2 && mode === "late, limit") out({ type: "result", subtype: "success", is_error: true, result: "You've hit your session limit" });
  else {
    if (late && turn === 1) await next();
    for (let i = 0; i < 5; i++) { await Bun.sleep(100); if (!late) take(); }
    out({ type: "assistant", message: { content: [{ type: "text", text: "answer" }] } });
    out({ type: "result", result: mode === "late, silent, crash" ? "" : "read: " + got.splice(0).join(" + "), total_cost_usd: 0.01, usage: {},
      permission_denials: denied && turn === 1 ? [{ tool_name: "Bash", tool_input: { command: "bun test" } }] : [] });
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

/** A job with a message it hasn't read when Harmonia restarts; `then` goes on from there, with `restart` for each one. */
const restarted = (then: string) => withFake(`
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
  mode("deaf");
  team.startJob(ch, "elliot", { title: "Work", brief: "the brief" });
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
