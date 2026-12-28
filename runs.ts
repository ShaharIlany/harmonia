// The `claude` runs this Harmonia started, one small file each in the data folder ("claude-runs"), so what a killed server left
// running can be told from everything else that runs `claude` on this computer: a second Harmonia, a candidate, your own
// terminal. Only a process with a file here is ever stopped, and only while it's provably still the same one.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setting } from "./env";
import { DATA } from "./paths";
import { isWindows } from "./platform";

const RUNS = join(DATA, "claude-runs");
/** `data`: the data folder it was started from, so a copy of this folder says nothing about its own Harmonia's runs. */
type RunFile = { data: string; server: number; pid: number; started: number; sessionId: string };
const fileOf = (pid: number) => join(RUNS, `${pid}.json`);

/**
 * Notes a run that has just started, and returns what to call when it has ended. Without a note (a full disk) it works
 * as usual, and is left alone if this server is killed. Windows ends what a killed server started, so it needs none.
 */
export function noteRun(pid: number, sessionId: string): () => void {
  if (isWindows) return () => {};
  leftovers(); // read before this one's file is there, or it would look like one of them
  try {
    mkdirSync(RUNS, { recursive: true });
    // Under its own name only once it's whole: half a note says nothing about whose run it is.
    writeFileSync(`${fileOf(pid)}.tmp`, JSON.stringify({ data: DATA, server: process.pid, pid, started: Date.now(), sessionId } satisfies RunFile));
    renameSync(`${fileOf(pid)}.tmp`, fileOf(pid));
  } catch (e) {
    console.error("[runs] noting a run failed:", e);
  }
  return () => drop(pid);
}

const drop = (pid: number) => {
  try {
    rmSync(fileOf(pid), { force: true });
  } catch {}
};

let left: RunFile[] | undefined;
/** The runs of the servers before this one that may still be there. */
function leftovers(): RunFile[] {
  if (left) return left;
  left = [];
  let names: string[] = [];
  try {
    names = readdirSync(RUNS);
  } catch {} // none yet
  for (const name of names) {
    try {
      const r: RunFile = JSON.parse(readFileSync(join(RUNS, name), "utf8"));
      if (r.data !== DATA || !Number.isInteger(r.pid) || r.pid <= 1 || name !== `${r.pid}.json` || !Number.isFinite(r.started) || typeof r.sessionId !== "string") continue;
      if (alive(r.pid)) left.push(r);
      else drop(r.pid);
    } catch {} // damaged: it proves nothing, so nothing is done with it
  }
  return left;
}

export type Listed = { pid: number; parent: number; started: number; command: string };

/** `ps` lines as `-o pid= -o ppid= -o lstart= -o command=` prints them, in English and UTC. */
export function parsePs(out: string): Listed[] {
  return out.split("\n").flatMap((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.+)$/);
    const started = m ? Date.parse(`${m[3]} UTC`) : NaN;
    return m && !Number.isNaN(started) ? [{ pid: Number(m[1]), parent: Number(m[2]), started, command: m[4] }] : [];
  });
}

/** What these processes are, or undefined when `ps` is refused, fails or takes too long: then nothing is known. */
async function processes(pids: number[]): Promise<Listed[] | undefined> {
  try {
    const p = Bun.spawn(["ps", "-ww", "-o", "pid=", "-o", "ppid=", "-o", "lstart=", "-o", "command=", "-p", [process.pid, ...pids].join(",")], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stdout: "pipe",
      stderr: "ignore",
      timeout: 2000,
      killSignal: "SIGKILL",
    });
    // A process stuck in the system doesn't even die at a SIGKILL, so the wait has an end of its own.
    const out = await Promise.race([new Response(p.stdout).text(), Bun.sleep(2500)]);
    const list = parsePs(out ?? "");
    // This server is always there: a list without it is no list.
    return list.some((l) => l.pid === process.pid) ? list : undefined;
  } catch {
    return undefined;
  }
}

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch (e: any) {
    return e?.code === "EPERM"; // there, and someone else's
  }
};

/** `claude` as the program, or as the script `node` or another interpreter runs. */
const CLAUDE_RUN = /^(\S+ )?(\S*\/)?claude(\s|$)/;

/**
 * Is this still the run in the file? Its number and start time say so, nothing else: what's in a command line can be
 * anything, a prompt that names a session too. "unsure" when it can't be told, or while the server that started it is up.
 */
function check(r: RunFile, list: Listed[] | undefined): "ours" | "gone" | "unsure" {
  if (!alive(r.pid)) return "gone";
  const p = list?.find((l) => l.pid === r.pid);
  if (!p) return "unsure";
  // ps gives whole seconds, and the note is written just after the start.
  if (p.started < r.started - 5000 || p.started > r.started + 2000) return "gone"; // another process with that number
  return p.parent !== r.server && CLAUDE_RUN.test(p.command) ? "ours" : "unsure";
}

/** Stops one, and says whether it's gone. It's looked up again right before each signal: its number may be another's by then. */
async function end(r: RunFile, list: typeof processes): Promise<boolean> {
  for (const signal of ["SIGTERM", "SIGKILL", undefined] as const) {
    const is = check(r, alive(r.pid) ? await list([r.pid]) : []);
    if (is === "gone") {
      left = leftovers().filter((x) => x !== r);
      // A run of this server may have got the same number since, and with it the file.
      if (noted(r.pid) === r.started) drop(r.pid);
      return true;
    }
    if (is === "unsure" || !signal) return false;
    try {
      process.kill(r.pid, signal);
    } catch {} // gone just now
    for (let i = 0; i < 20 && alive(r.pid); i++) await Bun.sleep(50);
  }
  return false;
}

/**
 * Stops the runs a killed server left behind on these sessions. True once none is left, so a session never gets a second
 * run beside one of them; false while one is there, or may be. Nothing in stub mode, where no run is real.
 */
export async function endLeftovers(sessionIds: string[], list = processes): Promise<boolean> {
  if (isWindows || setting("STUB")) return true;
  const mine = leftovers().filter((r) => sessionIds.includes(r.sessionId));
  return (await Promise.all(mine.map((r) => end(r, list)))).every(Boolean);
}

const noted = (pid: number): number | undefined => {
  try {
    return JSON.parse(readFileSync(fileOf(pid), "utf8")).started;
  } catch {
    return undefined;
  }
};

/** The processes this session waits for. */
export const leftoverPids = (sessionId: string) => leftovers().flatMap((r) => (r.sessionId === sessionId ? [r.pid] : []));

/** Might a run of an earlier server still work on this session? */
export const hasLeftover = (sessionId: string) => !isWindows && leftovers().some((r) => r.sessionId === sessionId);
