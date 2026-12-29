// The runs a killed server left behind (runs.ts): only a process this data folder has a note of, and that is provably
// still the same one, is ever stopped. The processes here are harmless ones the tests start themselves; `ps` is made up,
// because some sandboxes refuse it, except in the last test.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePs } from "../runs";

const tmp = mkdtempSync(join(tmpdir(), "harmonia-runs-"));
const ROOT = join(import.meta.dir, "..");
const started: Bun.Subprocess[] = [];
afterAll(() => {
  for (const p of started) p.kill("SIGKILL");
  rmSync(tmp, { recursive: true, force: true });
});

let data = "";
beforeEach(() => {
  data = mkdtempSync(join(tmp, "data-"));
  mkdirSync(join(data, "claude-runs"));
  writeFileSync(join(data, "settings.json"), JSON.stringify({ protectedGuard: false })); // no sandbox inside a sandbox
});

/** Something harmless that stays up. With `deaf`, a SIGTERM does nothing to it. */
const process_ = async (deaf = false) => {
  const p = Bun.spawn([process.execPath, "-e", `${deaf ? 'process.on("SIGTERM", () => {});' : ""} console.log("up"); setInterval(() => {}, 1000)`], { stdout: "pipe" });
  started.push(p);
  await p.stdout.getReader().read();
  return p;
};
const up = (p: Bun.Subprocess) => p.exitCode === null && p.signalCode === null;
const dead = 4_000_000; // no such process: the server that was killed
const note = (pid: number, o: object = {}) =>
  writeFileSync(join(data, "claude-runs", `${pid}.json`), JSON.stringify({ data, server: dead, pid, started: Date.now(), sessionId: "aaa", ...o }));
const CLAUDE = "/usr/local/bin/claude -p --agent leo --output-format stream-json --verbose --resume aaa";
/** A line as `ps` prints it. */
const line = (pid: number, o: { parent?: number; at?: number; command?: string } = {}) => {
  const [day, date, month, year, clock] = new Date(o.at ?? Date.now()).toUTCString().split(/,? /);
  return `${String(pid).padStart(5)} ${String(o.parent ?? 1).padStart(5)} ${day} ${month} ${String(Number(date)).padStart(2)} ${clock} ${year}     ${o.command ?? CLAUDE}`;
};

/** Runs `body` in a server's stead: its own process, on `data`, not in stub mode unless asked. `ps` is what a fake `ps` does. */
const asServer = async (body: string, ps = "exit 1", stub = false) => {
  const bin = mkdtempSync(join(tmp, "bin-"));
  writeFileSync(join(bin, "ps"), `#!/bin/sh\n${ps}\n`);
  // A run: it says what it's asked and exits, after a second if that has "slow" in it.
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
const out = (o) => console.log(JSON.stringify(o));
const prompt = await Bun.stdin.text();
if (prompt.includes("timed")) {
  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test", run_in_background: true, ...(prompt.includes("untimed") ? {} : { timeout: 1800000 }) } }] } });
  out({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1" });
  out({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", description: "the tests" }] });
}
if (prompt.includes("slow")) await Bun.sleep(1000);
out({ type: "result", result: "answer to " + prompt, usage: {}, total_cost_usd: 0 });
`);
  for (const f of ["ps", "claude"]) chmodSync(join(bin, f), 0o755);
  const script = join(bin, "run.ts");
  writeFileSync(script, `
    const { endLeftovers, hasLeftover } = await import(${JSON.stringify(join(ROOT, "runs.ts"))});
    const { runAgent } = await import(${JSON.stringify(join(ROOT, "runner.ts"))});
    const go = (o = {}) => runAgent({ agentId: "leo", cwd: ${JSON.stringify(bin)}, prompt: "x", sessionId: "aaa", resume: true, title: "t", allowedTools: [], systemPrompt: "", onActivity() {}, ...o });
    const result = await (async () => { ${body} })();
    console.log(JSON.stringify(result ?? null));
    process.exit(0);
  `);
  const env: Record<string, string | undefined> = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HARMONIA_DATA: data };
  if (!stub) delete env.HARMONIA_STUB;
  const p = Bun.spawn([process.execPath, script], { env, cwd: bin, stdout: "pipe", stderr: "inherit" });
  return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").pop()!);
};
/** A fake `ps` that lists the server asking, and these lines. */
const lists = (...lines: string[]) => `for last; do :; done; me=\${last%%,*}\necho "$me 1 Mon Dec 28 10:00:00 2026 bun server.ts"\ncat <<'END'\n${lines.join("\n")}\nEND`;
const END = `return endLeftovers(["aaa"]);`;
const unixTest = test.skipIf(process.platform === "win32");

unixTest("a run this data folder has a note of is stopped, and forgotten", async () => {
  const run = await process_();
  note(run.pid);
  expect(await asServer(END, lists(line(run.pid)))).toBe(true);
  await run.exited;
  expect(run.signalCode).toBe("SIGTERM");
  expect(readdirSync(join(data, "claude-runs"))).toEqual([]);
});

unixTest("one that ignores that is killed", async () => {
  const run = await process_(true);
  note(run.pid);
  expect(await asServer(END, lists(line(run.pid)))).toBe(true);
  await run.exited;
  expect(run.signalCode).toBe("SIGKILL");
}, 15_000);

unixTest("without a note nothing is stopped: another Harmonia's run, your own claude on the same session, or one whose prompt names it", async () => {
  const other = await process_();
  const yours = await process_();
  const names = await process_();
  const mentions = "claude -p --output-format stream-json --session-id ccc look at claude -p --resume aaa";
  const ps = lists(line(other.pid), line(yours.pid, { command: "claude --resume aaa" }), line(names.pid, { command: mentions }));
  expect(await asServer(END, ps)).toBe(true);
  expect([other, yours, names].map(up)).toEqual([true, true, true]);
});

unixTest("notes copied from another data folder say nothing", async () => {
  const run = await process_();
  note(run.pid, { data: "/another/Harmonia" });
  expect(await asServer(END, lists(line(run.pid)))).toBe(true);
  expect(up(run)).toBe(true);
  expect(existsSync(join(data, "claude-runs", `${run.pid}.json`))).toBe(true);
});

unixTest("a number another process has by now isn't stopped, and holds nothing up", async () => {
  // The second one's prompt names the session, which says nothing either.
  for (const command of ["/usr/local/bin/claude -p --resume bbb", CLAUDE]) {
    const run = await process_();
    note(run.pid, { started: Date.now() - 60_000 });
    expect(await asServer(END, lists(line(run.pid, { command })))).toBe(true);
    expect(up(run)).toBe(true);
    expect(readdirSync(join(data, "claude-runs"))).toEqual([]);
  }
});

unixTest("the start time is read again before the SIGKILL: changed or unreadable, there is none", async () => {
  for (const [second, gone] of [["another", true], ["refused", false]] as const) {
    const run = await process_(true); // still up after the SIGTERM
    note(run.pid);
    const then = second === "refused" ? "exit 1" : lists(line(run.pid, { at: Date.now() + 60_000 }));
    const ps = `if [ -e "$0.once" ]; then\n${then}\nexit; fi\ntouch "$0.once"\n${lists(line(run.pid))}`;
    expect(await asServer(END, ps)).toBe(gone);
    expect(up(run)).toBe(true);
    run.kill("SIGKILL");
    await run.exited;
  }
}, 15_000);

unixTest("a run whose server is still up, or that isn't claude any more, isn't stopped", async () => {
  for (const [server, o] of [[process.pid, { parent: process.pid }], [dead, { command: "/usr/bin/vim claude.md" }]] as const) {
    const run = await process_();
    note(run.pid, { server });
    expect(await asServer(END, lists(line(run.pid, o)))).toBe(false);
    expect(up(run)).toBe(true);
  }
}, 15_000);

unixTest("in stub mode nothing is stopped", async () => {
  const run = await process_();
  note(run.pid);
  await asServer(END, lists(line(run.pid)), true);
  expect(up(run)).toBe(true);
});

unixTest("ps refused, hanging or printing nonsense: nothing is stopped, and the session waits until its old run is gone", async () => {
  for (const ps of ["exit 1", "exec sleep 30", "echo hello", lists()]) {
    const run = await process_();
    note(run.pid);
    const at = Date.now();
    expect(await asServer(END, ps)).toBe(false);
    expect(Date.now() - at).toBeLessThan(8000);
    expect(up(run)).toBe(true);
    run.kill("SIGKILL");
    await run.exited;
  }
  const run = await process_();
  note(run.pid);
  const said = asServer(`
    const said = [];
    const other = await go({ sessionId: "bbb" }).done; // another session isn't held up
    const stopped = go(); stopped.stop();
    const { isError } = await stopped.done;
    const held = go({ onActivity: (s) => { said.push(s); if (said.length === 1) process.kill(${run.pid}, "SIGKILL"); } });
    const sent = held.send("m", "hi");
    return { other: other.text, isError, sent, held: (await held.done).text, said };
  `);
  expect(await said).toEqual({ other: "answer to x", isError: true, sent: false, held: "answer to x", said: ["waiting: its run from before Harmonia closed may still be going"] });
}, 60_000);

unixTest("a start with the list still on stops a job's old run, isn't held up by a ps that hangs, and does nothing in stub mode", async () => {
  const start = (pid: number) => `
    const { Team } = await import(${JSON.stringify(join(ROOT, "team.ts"))});
    const { createChannel } = await import(${JSON.stringify(join(ROOT, "store.ts"))});
    const ch = createChannel("old", process.env.HARMONIA_DATA);
    ch.jobs.push({ id: "j1", kind: "job", agentId: "leo", sessionId: "aaa", title: "t", brief: "b", status: "stopped", startedAt: 1, cost: 0, allowed: [] });
    const team = new Team(() => {}, "http://127.0.0.1:0");
    team.out = { on: true, since: 1, items: [{ id: "1", channelId: ch.id, chat: "#old", agentId: "leo", kind: "job", jobId: "j1", what: "t", where: "x", state: "cut" }] };
    const at = Date.now();
    team.resumeAfterRestart();
    const took = Date.now() - at;
    for (let i = 0; i < 30; i++) { await Bun.sleep(100); try { process.kill(${pid}, 0); } catch { break; } }
    return took;
  `;
  for (const [how, ps, stub] of [["stopped", "", false], ["hangs", "exec sleep 30", false], ["stub", "", true]] as const) {
    const run = await process_();
    note(run.pid);
    expect(await asServer(start(run.pid), ps || lists(line(run.pid)), stub)).toBeLessThan(1000);
    expect(up(run)).toBe(how !== "stopped");
    run.kill("SIGKILL");
    await run.exited;
  }
}, 30_000);

unixTest("a run is noted while it works, and not after", async () => {
  const [during, after] = await asServer(`
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = process.env.HARMONIA_DATA + "/claude-runs/";
    const run = go({ prompt: "slow", resume: false });
    const during = readdirSync(dir).map((f) => ({ file: f, ...JSON.parse(readFileSync(dir + f, "utf8")), me: process.pid, now: Date.now() }));
    await run.done;
    await Bun.sleep(0);
    return [during, readdirSync(dir)];
  `);
  expect(during).toHaveLength(1);
  expect(during[0]).toMatchObject({ file: `${during[0].pid}.json`, data, server: during[0].me, sessionId: "aaa" });
  expect(Math.abs(during[0].now - during[0].started)).toBeLessThan(1000);
  expect(after).toEqual([]);
});

unixTest("an answer with a timed command still running says the run goes on; one without a timeout doesn't", async () => {
  const told = await asServer(`
    const ask = (prompt) => new Promise((r) => { const run = go({ prompt, resume: false, onAnswered: (left, at, goesOn) => r([left, goesOn]) }); });
    return [await ask("timed"), await ask("untimed"), await ask("plain")];
  `);
  expect(told).toEqual([[["the tests"], true], [["the tests"], false], [[], false]]);
});

unixTest("a crash while a note is being written leaves no half note under a run's name", async () => {
  const script = join(data, "crash.ts");
  // The server dies when half of the note is on disk.
  writeFileSync(script, `
    import { mock } from "bun:test";
    const fs = { ...(await import("node:fs")) };
    const write = fs.writeFileSync;
    mock.module("node:fs", () => ({ ...fs, writeFileSync: (f, text) => { if (!f.includes("claude-runs")) return write(f, text); write(f, text.slice(0, text.length / 2)); process.kill(process.pid, "SIGKILL"); } }));
    const { noteRun } = await import(${JSON.stringify(join(ROOT, "runs.ts"))});
    noteRun(4242, "aaa");
  `);
  const p = Bun.spawn([process.execPath, script], { env: { ...process.env, HARMONIA_DATA: data }, stderr: "pipe" });
  await p.exited;
  expect(p.signalCode).toBe("SIGKILL"); // it got that far
  expect(readdirSync(join(data, "claude-runs")).filter((f) => f.endsWith(".json"))).toEqual([]);
});

unixTest("a wait for an old run is told once, with its number, and it's still the only run on the session", async () => {
  const run = await process_();
  note(run.pid);
  const r = await asServer(`
    const { Team } = await import(${JSON.stringify(join(ROOT, "team.ts"))});
    const { createChannel, messages } = await import(${JSON.stringify(join(ROOT, "store.ts"))});
    const ch = createChannel("stuck", process.env.HARMONIA_DATA);
    ch.jobs.push({ id: "j1", kind: "job", agentId: "leo", sessionId: "aaa", title: "t", brief: "b", status: "stopped", startedAt: 1, cost: 0, allowed: [] });
    const team = new Team(() => {}, "http://127.0.0.1:0");
    team.wake = () => {};
    team.stuckAfter = 100;
    const said = () => messages.get(ch.id).filter((m) => m.author === "system").map((m) => m.text);
    team.runJob(ch, ch.jobs[0], "go on", true);
    for (let i = 0; i < 150 && !said().length; i++) await Bun.sleep(100);
    await Bun.sleep(3000); // another try or two
    const waiting = { said: said(), status: ch.jobs[0].status, activity: ch.jobs[0].activity };
    let up = true; try { process.kill(${run.pid}, 0); } catch { up = false; }
    team.stopJob(ch, "j1");
    while (team.jobRuns.size) await Bun.sleep(50);
    return { ...waiting, up };
  `, "exit 1");
  expect(r.said).toHaveLength(1);
  expect(r.said[0]).toContain(`process ${run.pid}`);
  expect(r.said[0]).toContain(`kill ${run.pid}`);
  expect(r).toMatchObject({ status: "running", activity: "waiting: its run from before Harmonia closed may still be going", up: true });
}, 40_000);

unixTest("a job stopped while it waits for an old run is told its new brief when you're back, with the message it hadn't read", async () => {
  const run = await process_();
  note(run.pid);
  const r = await asServer(`
    const { Team } = await import(${JSON.stringify(join(ROOT, "team.ts"))});
    const { createChannel } = await import(${JSON.stringify(join(ROOT, "store.ts"))});
    // A job's input stays open until it has answered, so this one answers to its first line.
    await Bun.write(Bun.which("claude"), \`#!\${process.execPath}
      for await (const l of console) {
        console.log(JSON.stringify({ ...JSON.parse(l), isReplay: true }));
        console.log(JSON.stringify({ type: "result", result: JSON.parse(l).message.content, usage: {}, total_cost_usd: 0 }));
        process.exit(0);
      }\`);
    const ch = createChannel("brief", process.env.HARMONIA_DATA);
    ch.jobs.push({ id: "j1", kind: "job", agentId: "leo", sessionId: "aaa", title: "t", brief: "the first brief", status: "done", startedAt: 1, cost: 0, allowed: [] });
    ch.nextJob = 2;
    const team = new Team(() => {}, "http://127.0.0.1:0");
    team.wake = () => {};
    team.startJob(ch, "leo", { title: "t2", brief: "the NEW brief", continue_job: "j1" });
    const job = ch.jobs[1];
    const refused = team.messageJob(ch, "leo", "j2", "hello");
    job.messages = [{ id: "m", at: 1, text: "use port 5000" }]; // one its last run hadn't read
    const stopped = async () => { while (team.jobRuns.size) await Bun.sleep(50); };
    // Twice: it's stopped again before it has read anything.
    for (const round of [1, 2]) {
      team.headOut();
      team.cutSaving();
      await stopped();
      if (round === 2) process.kill(${run.pid}, "SIGKILL");
      team.resumeStopped();
    }
    await stopped();
    return { refused, report: job.report, left: job.unreadPrompt };
  `, "exit 1");
  expect(r.report.split("the NEW brief")).toHaveLength(2);
  expect(r.report.split("use port 5000")).toHaveLength(2);
  expect(r.report).not.toContain("Continue the job from where you stopped");
  expect(r.left).toBeUndefined(); // read now
  expect(r.refused).toContain("hasn't started yet");
}, 40_000);

test("a candidate's copy of the data leaves the notes out", () => {
  const skip = readFileSync(join(ROOT, "candidate.ts"), "utf8").match(/SKIP_DATA = (\[.*\]);/)![1];
  expect(JSON.parse(skip)).toContain("claude-runs");
});

test("ps lines, as macOS and Linux print them", () => {
  expect(parsePs("  501     1 Mon Dec  7 09:05:01 2026     /bin/claude -p --resume aaa\n1234567 88 Thu Jan 15 23:59:59 2026 claude\nnonsense\n")).toEqual([
    { pid: 501, parent: 1, started: Date.UTC(2026, 11, 7, 9, 5, 1), command: "/bin/claude -p --resume aaa" },
    { pid: 1234567, parent: 88, started: Date.UTC(2026, 0, 15, 23, 59, 59), command: "claude" },
  ]);
});

const psWorks = (() => {
  try {
    return process.platform !== "win32" && Bun.spawnSync(["ps", "-o", "pid=", "-p", String(process.pid)]).exitCode === 0;
  } catch {
    return false;
  }
})();
test.skipIf(!psWorks)("with the real ps: the noted run is stopped, one with another start time isn't", async () => {
  // Orphaned, as a killed server leaves them: the shell that started them exits at once.
  const bin = join(tmp, "real");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nwhile :; do sleep 1; done\n");
  chmodSync(join(bin, "claude"), 0o755);
  const orphan = () => Number(Bun.spawnSync(["/bin/sh", "-c", `"${bin}/claude" -p --resume aaa >/dev/null 2>&1 & echo $!`]).stdout.toString());
  const [ours, reused] = [orphan(), orphan()];
  const there = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
  try {
    note(ours);
    note(reused, { started: Date.now() - 3_600_000, sessionId: "bbb" });
    expect(await asServer(`return endLeftovers(["aaa", "bbb"]);`, `exec ${Bun.which("ps")} "$@"`)).toBe(true);
    expect([there(ours), there(reused)]).toEqual([false, true]);
  } finally {
    for (const pid of [ours, reused]) if (there(pid)) process.kill(pid, "SIGKILL");
  }
}, 15_000);
