// message_job: a message to a running job. The Team side runs on the stub; the runner side on a fake claude that speaks
// stream-json the way the real one does (a message is repeated once read, and it exits only when stdin closes).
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
  expect(elliot({ job_id: "j1", text: "x" })).toContain("permission card");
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

// The fake: works for `steps` × 100 ms, reads messages between steps, answers, and takes a queued message as a new turn.
const FAKE = `#!${process.execPath}
const out = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
const queue = []; let eof = false;
(async () => { let b = ""; for await (const c of Bun.stdin.stream()) { b += new TextDecoder().decode(c); let n; while ((n = b.indexOf("\\n")) >= 0) { queue.push(JSON.parse(b.slice(0, n))); b = b.slice(n + 1); } } eof = true; })();
const got = [];
const take = () => { for (const m of queue.splice(0)) { got.push(m.message.content); out({ ...m, isReplay: true }); } };
while (!queue.length) await Bun.sleep(10);
do {
  out({ type: "system", subtype: "init" });
  take();
  const late = got[0].includes("LATE");
  for (let i = 0; i < 5; i++) { await Bun.sleep(100); if (!late) take(); }
  out({ type: "assistant", message: { content: [{ type: "text", text: "answer" }] } });
  if (got.length > 1 && late) got[0] = "";
  out({ type: "result", result: "read: " + got.join(" + "), total_cost_usd: 0.01, usage: {} });
  while (!queue.length && !eof) await Bun.sleep(10);
} while (queue.length);
`;

test.skipIf(process.platform === "win32")("the runner closes stdin at the answer, but not while a message is unread", async () => {
  const bin = join(tmp, "claude");
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  // runner.ts looks claude up when it loads, and reads the stub setting on each run: a process of its own has neither.
  const script = join(tmp, "run.ts");
  writeFileSync(script, `
    import { runAgent } from ${JSON.stringify(join(import.meta.dir, "..", "runner.ts"))};
    const go = async (prompt, message, messages = true) => {
      const read = [];
      let answered = 0;
      const run = runAgent({ agentId: "elliot", cwd: ${JSON.stringify(tmp)}, prompt, sessionId: crypto.randomUUID(), resume: false, title: "t", allowedTools: [],
        systemPrompt: "", onActivity() {}, onAnswered: () => answered++, ...(messages && { onMessageRead: (id) => read.push(id) }) });
      let sent;
      if (message) { await Bun.sleep(350); sent = run.send("m1", message); }
      const r = await run.done;
      return { text: r.text, read, sent, answered, after: run.send("m2", "late") };
    };
    console.log(JSON.stringify([await go("brief"), await go("brief", "MSG"), await go("LATE", "MSG")]));
  `);
  const env: Record<string, string | undefined> = { ...process.env, PATH: `${tmp}:${process.env.PATH}`, HARMONIA_DATA: tmp };
  writeFileSync(join(tmp, "settings.json"), JSON.stringify({ protectedGuard: false })); // no sandbox inside a sandbox
  delete env.HARMONIA_STUB;
  const p = Bun.spawn([process.execPath, script], { env, cwd: tmp, stdout: "pipe", stderr: "inherit" });
  const [plain, mid, late] = JSON.parse((await new Response(p.stdout).text()).trim().split("\n").pop()!);
  expect(plain).toMatchObject({ text: "read: brief", read: [], answered: 1, after: false });
  expect(mid).toMatchObject({ text: "read: brief + MSG", read: ["m1"], sent: true, answered: 1, after: false });
  // It answered before reading the message: that answer stands, and the message gets a turn of its own.
  expect(late).toMatchObject({ text: "read: LATE\n\nread:  + MSG", read: ["m1"], sent: true, after: false });
}, 20_000);
