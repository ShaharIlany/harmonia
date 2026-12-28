import type { Subprocess } from "bun";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { STUB_PROJECTS, projectSlug } from "./projects";
import { USER_NAME } from "./roster";
import { OUT_NOTE, SAVE_PROMPT } from "./heading-out";
import { setting } from "./env";
import { guarded, PROTECTED_NOTE } from "./sandbox";
import { recordResult, runCost, type RunKind, type RunRecord } from "./usage";
import { stopProcessTree } from "./platform";
import { endLeftovers, hasLeftover, leftoverPids, noteRun } from "./runs";

// Stopping a run and what it started is platform work, so it lives in platform.ts.
export const stopTree = stopProcessTree;

export type Denial = { tool: string; rule: string; summary: string };
export type RunResult = {
  text: string;
  sessionId: string;
  isError: boolean;
  cost?: number; // what this run cost
  sessionCost?: number; // what the session has cost so far, this run included (Claude Code's total_cost_usd)
  model?: string; // the model that answered (its subagents may use others)
  tokens?: number;
  inputTotal?: number; // input tokens across the turn's API calls: fresh + cache write + cache read
  cacheRead?: number; // the part of inputTotal served from the prompt cache
  context?: number; // conversation size at the turn's last API call
  firstInput?: number; // input size of the run's first API call: what it carries before it has done anything
  denials: Denial[];
  answered?: boolean; // it gave its answer, even if it was stopped or closed after that
  last?: string; // the last of its answers: `text` has them all
  /**
   * It ended a turn well, but another one (for a message, or a background task that ended) didn't end in a good result:
   * the errors those turns gave, how the run itself ended if that was in the middle of one, the ids of the messages it
   * hadn't finished, and whether the prompt's own turn was one of those that failed.
   */
  cutOff?: { errors: string[]; exit?: string; messages: string[]; prompt: boolean };
  leftRunning?: string[]; // closed after its answer because of these background tasks, still running
  closedAfter?: number; // with leftRunning: how long after its answer it was closed (ms)
};
export type RunOptions = {
  agentId: string;
  cwd: string;
  prompt: string;
  sessionId: string;
  resume: boolean; // continue sessionId, or start a new session with that id
  title: string; // session display name in Claude Code, e.g. "[Leo] #general · Fix the upload check"
  allowedTools: string[];
  systemPrompt: string; // jobs: appended to Claude Code's prompt; chat: the whole system prompt
  onActivity: (status: string) => void;
  onText?: (text: string) => void; // the session's own words between tool calls (not its subagents')
  onTool?: (name: string, input: Record<string, any>) => void; // each tool call of the session itself
  onToolResult?: (text: string, isError: boolean) => void; // what came back
  /**
   * It gave its answer, and these background tasks it started are still running (claude -p doesn't exit until they
   * end); Harmonia closes it at closesAt if they still are. Called again with undefined if one of them wakes it for
   * another turn. `goesOn`: one of them has a timeout, so it ends by itself (tests, a build) and the run then goes on.
   */
  onAnswered?: (leftRunning: string[] | undefined, closesAt?: number, goesOn?: boolean) => void;
  /**
   * Keeps stdin open until the run's answer, so Run.send can add messages while it works; called with a message's id
   * when the session has read it. Without this, the prompt is all the run ever gets.
   */
  onMessageRead?: (id: string) => void;
  onPromptRead?: () => void; // with onMessageRead: the session has read the prompt
  /** Called once if, after `stuckAfter` ms, it still can't start: these processes, from before Harmonia closed, may be at work on its session. */
  onStuck?: (pids: number[]) => void;
  stuckAfter?: number;
  /** A chat turn: no agent file and no built-in tools, only the MCP servers in mcpConfig. */
  chat?: { model: string; effort: string; mcpConfig: string; tools?: string[] };
  ephemeral?: boolean; // don't save the session (dry runs)
  permissionMode?: string; // Claude Code's --permission-mode: bypassPermissions (default here), acceptEdits or default
  mode?: string[]; // replaces the agent/chat arguments (the router's own flags)
  model?: string; // jobs: run at this model instead of the agent file's
  effort?: string; // jobs: and at this effort
  compact?: string; // the teammate's compaction limit for this kind of run (roster.ts); "" or unset is the default
};

/** A small job (a lookup, a summary, a mechanical change) doesn't need the agent file's Opus at high effort. */
export const SMALL_JOB = { model: "sonnet", effort: "medium" };
/** The models a teammate can pick for one job (start_job's `model`). Opus costs about twice as much as Sonnet. */
export const JOB_MODELS = ["sonnet", "opus"];

/**
 * `--model` / `--effort` for a job. They sit next to `--agent` and are meant to override the agent file's own
 * model and effort (the chat turns already pass them the same way); nothing is added when there is no override.
 */
export const overrideArgs = (model?: string, effort?: string) => [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])];

/** File edits always go through a job, so every change has a card and its own session. */
export const NO_CHAT_TOOLS = ["Edit", "Write", "NotebookEdit"];
export const JOB_TOOLS = ["mcp__team__start_job", "mcp__team__check_jobs", "mcp__team__read_job", "mcp__team__message_job", "mcp__team__stop_job", "mcp__team__request_tool"];

/** The chat side's tools: the agent's allowlist without file edits, plus the job tools. Undefined = every tool. */
export const chatToolsFor = (allowlist: string[]) =>
  allowlist.length ? [...allowlist.filter((t) => !NO_CHAT_TOOLS.includes(t)), ...JOB_TOOLS] : undefined;
/** `send`: gives a working run (one with onMessageRead) a message, under a UUID. False when it no longer takes any. */
export type Run = { done: Promise<RunResult>; stop: () => void; send: (id: string, text: string) => boolean };

/**
 * The Claude Code program. npm on Windows puts a claude.cmd shim on the PATH, and Bun won't pass a .cmd the characters
 * a system prompt holds, so this is the claude.exe the shim starts.
 */
function findClaude() {
  const found = Bun.which("claude") ?? join(homedir(), ".local/bin/claude");
  if (!/\.(cmd|bat)$/i.test(found)) return found;
  const exe = join(dirname(found), "node_modules/@anthropic-ai/claude-code/bin/claude.exe");
  return existsSync(exe) ? exe : found;
}
export const CLAUDE = findClaude();

/** The Claude plan's usage windows, as every CLI run reports them. Utilization is 0–1; resetsAt is epoch seconds. */
export type Usage = {
  fiveHour?: { utilization: number; resetsAt: number; status: string };
  sevenDay?: { utilization: number; resetsAt: number; status: string };
  at: number;
};
let usageListener: (u: Usage) => void = () => {};
export const onUsage = (fn: (u: Usage) => void) => void (usageListener = fn);

function readUsage(info: any) {
  const w = info?.unifiedWindows;
  if (!w) return;
  const win = (x: any) => (x && typeof x.utilization === "number" ? { utilization: x.utilization, resetsAt: x.resetsAt, status: x.status } : undefined);
  usageListener({ fiveHour: win(w.five_hour), sevenDay: win(w.seven_day), at: Date.now() });
}

const childEnv = () => {
  // Don't let the child think it runs inside another Claude Code session.
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT"]) delete env[k];
  // Keep each session's prompt cache warm for an hour between messages, not five minutes.
  env.CLAUDE_CODE_PROMPT_CACHE_TTL ??= "1h";
  return env;
};

const HAIKU = "claude-haiku-5-5"; // the one-shot runs below

/** A one-shot Haiku run's `result` event: its cost and token counts, as the arguments recordResult takes after the kind. */
function resultUsage(ev: any, who: Pick<RunRecord, "agentId" | "channelId" | "jobId">): [Parameters<typeof recordResult>[1], Parameters<typeof recordResult>[2]] {
  const u = ev.usage ?? {};
  const inputTotal = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  return [{ cost: ev.total_cost_usd, inputTotal, cacheRead: u.cache_read_input_tokens ?? 0, model: HAIKU }, { ...who, ms: ev.duration_ms }];
}

/** A one-shot Haiku answer with no tools and no saved session (status summaries, splitting an ask). Empty on failure. */
export async function quickAnswer(system: string, prompt: string, cwd: string, who: Pick<RunRecord, "agentId" | "channelId" | "jobId"> = {}, kind: RunKind = "status"): Promise<string> {
  if (setting("STUB")) return "(stub) ETA ~5 min: I'm checking the saved column order. Waiting for the dev env to finish building, about 2 more minutes.";
  const proc = Bun.spawn(guarded(
    [CLAUDE, "-p", "--model", HAIKU, "--effort", "low", "--tools", "", "--strict-mcp-config", "--setting-sources", "project",
      "--disable-slash-commands", "--system-prompt", system, "--no-session-persistence", "--output-format", "stream-json", "--verbose"], cwd),
    { cwd, env: childEnv(), stdin: new TextEncoder().encode(prompt), stdout: "pipe", stderr: "ignore" },
  );
  const timer = setTimeout(() => stopTree(proc), 90_000);
  const out = await new Response(proc.stdout).text();
  clearTimeout(timer);
  let result = "";
  for (const l of out.split("\n")) {
    try {
      const ev = JSON.parse(l);
      if (ev.type === "rate_limit_event") readUsage(ev.rate_limit_info);
      if (ev.type === "result") recordResult(kind, ...resultUsage(ev, who));
      if (ev.type === "result" && !ev.is_error) result = String(ev.result ?? "").trim();
    } catch {}
  }
  return result;
}

/** A one-word Haiku run with no tools and no saved session, just to read the current usage. */
export async function probeUsage(cwd: string) {
  if (setting("STUB")) {
    const now = Date.now() / 1000;
    return readUsage({ unifiedWindows: { five_hour: { utilization: 0.12, resetsAt: now + 3 * 3600, status: "allowed" }, seven_day: { utilization: 0.31, resetsAt: now + 4 * 86400, status: "allowed" } } });
  }
  const proc = Bun.spawn(guarded(
    [CLAUDE, "-p", "--model", HAIKU, "--tools", "", "--strict-mcp-config", "--setting-sources", "project", "--disable-slash-commands",
      "--system-prompt", "Reply with OK.", "--no-session-persistence", "--output-format", "stream-json", "--verbose", "ok"], cwd),
    { cwd, env: childEnv(), stdout: "pipe", stderr: "ignore" },
  );
  const out = await new Response(proc.stdout).text();
  for (const l of out.split("\n")) {
    if (!l.includes("rate_limit_event") && !l.includes('"type":"result"')) continue;
    try {
      const ev = JSON.parse(l);
      if (ev.type === "result") recordResult("probe", ...resultUsage(ev, {}));
      else readUsage(ev.rate_limit_info);
    } catch {}
  }
}

const short = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** One line about what a tool call is doing, for the "is working…" bar. `full`: all of it, as it was written. */
export function describeTool(name: string, input: Record<string, any> = {}, full = false): string {
  const tool = name.replace(/^mcp__.*?__/, "");
  const detail = input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? "";
  return detail ? `${tool}: ${full ? detail : short(String(detail).replace(/\s+/g, " "))}` : tool;
}

/** The --allowedTools rule that would let this exact call through. */
function ruleFor(tool: string, input: Record<string, any> = {}): string {
  return tool === "Bash" && input.command ? `Bash(${input.command})` : tool;
}

/**
 * Adds a refused call to a run's list: once per rule and summary, which is what team.ts tells requests apart by. The
 * summary is the whole request: the card shows what you allow, and two long ones can differ just at the end.
 */
function addDenial(denials: Map<string, Denial>, tool: string, input: Record<string, any> = {}) {
  const rule = ruleFor(tool, input);
  const summary = describeTool(tool, input, true);
  denials.set(`${rule}\n${summary}`, { tool, rule, summary });
}

/**
 * How long a run may stay open after its answer, for background tasks it left running (HARMONIA_LINGER_MINUTES).
 * claude -p waits for them, and one that never ends (a dev server, a browser driver) would hold it open for good.
 * A task that ends in time wakes it for another turn, whose answer adds to the first.
 */
const lingerMinutes = Number(setting("LINGER_MINUTES"));
const LINGER_MS = (lingerMinutes > 0 ? lingerMinutes : 10) * 60_000;
/** The longest it waits for a background command's own timeout (a job can ask for any). */
const MAX_WAIT_MS = 3 * 60 * 60_000;

/**
 * How long a run stays open after its answer, given when each background task still running stops by itself.
 * A Bash command's `timeout` is kept in the background too: Claude Code stops it then and wakes the run, so wait until
 * the last of those (and a minute for the wake). One with no limit (a dev server) may never end: LINGER_MS for that.
 */
function waitAfterAnswer(stopsAt: (number | undefined)[]) {
  const last = Math.max(0, ...stopsAt.map((t) => (t ?? 0) + 60_000 - Date.now()));
  return Math.min(MAX_WAIT_MS, Math.max(LINGER_MS, last));
}

/**
 * The size at which Claude Code compacts a session (CLAUDE_CODE_AUTO_COMPACT_WINDOW; it compacts about 13k below it).
 * HARMONIA_CHAT_COMPACT_WINDOW / HARMONIA_JOB_COMPACT_WINDOW change it ("150k", "300000"), "off" leaves the model's
 * own window. Claude Code's smallest is 100k.
 * Chat turns get their channel's new messages in the prompt, so a chat session needs little history: 100k. Jobs keep
 * more of their work in view: 200k, which still compacts a job that goes on for hours or is continued round after round.
 * A teammate's own limit (the agent page) beats all of this.
 */
const COMPACT_WINDOW = { CHAT: "100k", JOB: "200k" };
function compactWindow(kind: keyof typeof COMPACT_WINDOW): string | undefined {
  const v = setting(`${kind}_COMPACT_WINDOW`)?.trim() || COMPACT_WINDOW[kind];
  return v.toLowerCase() === "off" ? undefined : v;
}

// Claude Code never uses more than the model has, so this is every model's whole window. It has to be said: with the
// variable unset, an inherited value or Claude Code's own settings would still decide.
const WHOLE_WINDOW = "1000000";

/** Sets a run's compaction window. `own` is the teammate's choice (roster.ts), "" or undefined for the default. */
export function setCompactWindow(env: Record<string, string | undefined>, kind: keyof typeof COMPACT_WINDOW, own?: string) {
  if (own) return void (env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = own === "off" ? WHOLE_WINDOW : own);
  const window = compactWindow(kind);
  if (window) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ??= window;
}

/** What a run gets when the teammate has no limit of its own, as the agent page names it. */
export function defaultCompactWindow(kind: keyof typeof COMPACT_WINDOW): string {
  return process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? compactWindow(kind) ?? "off";
}

export function runAgent(o: RunOptions): Run {
  if (setting("STUB")) return stubRun(o);
  return o.resume && hasLeftover(o.sessionId) ? afterLeftovers(o) : startRun(o);
}

/** A run whose session a killed server may still have at work: it starts once that one is certainly gone. */
function afterLeftovers(o: RunOptions): Run {
  let run: Run | undefined;
  let stopped = false;
  let told = false;
  const since = Date.now();
  const done = (async (): Promise<RunResult> => {
    for (let first = true; !stopped && !(await endLeftovers([o.sessionId])); first = false) {
      if (first) o.onActivity("waiting: its run from before Harmonia closed may still be going");
      if (!told && !stopped && Date.now() - since >= (o.stuckAfter ?? 60_000)) {
        told = true;
        o.onStuck?.(leftoverPids(o.sessionId));
      }
      await Bun.sleep(2000);
    }
    if (stopped) return { text: "Stopped before it started.", sessionId: o.sessionId, isError: true, denials: [] };
    run = startRun(o);
    return run.done;
  })();
  return { done, send: (id, text) => run?.send(id, text) ?? false, stop: () => ((stopped = true), run?.stop()) };
}

function startRun(o: RunOptions): Run {
  const sessionId = o.sessionId;
  // A chat turn runs as an inline agent: the chat prompt, and the teammate's own tools (minus file edits) plus the
  // job tools. The definition is the same every turn, so the cached prefix holds.
  const chatAgent = `${o.agentId}-chat`;
  const systemPrompt = guarded([], o.cwd).length ? `${o.systemPrompt}\n\n${PROTECTED_NOTE}` : o.systemPrompt;
  const mode = o.mode ?? (o.chat
    ? [
        "--agents", JSON.stringify({
          [chatAgent]: { description: `${o.title}: the teammate's chat side`, prompt: systemPrompt, ...(o.chat.tools ? { tools: o.chat.tools } : {}) },
        }),
        "--agent", chatAgent,
        ...(o.chat.tools ? [] : ["--disallowedTools", ...NO_CHAT_TOOLS]),
        "--model", o.chat.model,
        "--effort", o.chat.effort,
        // Re-render the prompt each turn, so edited instructions apply at once. It's the same text every turn
        // otherwise, so the cache still hits.
        "--system-prompt-snapshot", "off",
        "--mcp-config", o.chat.mcpConfig,
        "--disable-slash-commands",
      ]
    : ["--agent", o.agentId, ...overrideArgs(o.model, o.effort), "--append-system-prompt", systemPrompt]);
  const args = [
    "-p",
    ...mode,
    "--output-format", "stream-json",
    // Claude Code hands a message to the session after the tool call it's in, and repeats it in its output once it's read.
    ...(o.onMessageRead ? ["--input-format", "stream-json", "--replay-user-messages"] : []),
    "--verbose",
    "--permission-mode", o.permissionMode ?? "bypassPermissions",
    "--name", o.title,
    ...(o.ephemeral ? ["--no-session-persistence"] : []),
    ...(o.resume ? ["--resume", sessionId] : ["--session-id", sessionId]),
    ...(o.allowedTools.length ? ["--allowedTools", ...o.allowedTools] : []),
  ];
  const env = childEnv();
  // Every API call re-reads the whole conversation, so a session that is never compacted gets dearer with each step.
  // With a 1M window, the chat sessions reached 600k and long jobs 590k. Compacting at a smaller window keeps them small.
  if (!o.mode) setCompactWindow(env, o.chat ? "CHAT" : "JOB", o.compact);

  const proc = Bun.spawn(guarded([CLAUDE, ...args], o.cwd), {
    cwd: o.cwd,
    env,
    stdin: o.onMessageRead ? "pipe" : new TextEncoder().encode(o.prompt),
    stdout: "pipe",
    stderr: "pipe",
  });
  void proc.exited.then(noteRun(proc.pid, sessionId));
  const stdin = typeof proc.stdin === "object" ? proc.stdin : undefined;
  const unread = new Set<string>(); // messages sent and not read yet
  let open = !!stdin;
  const closeInput = () => {
    if (!open) return;
    open = false;
    // It may have exited already, and then there's nothing to close.
    void (async () => stdin!.end())().catch(() => {});
  };
  const send = (id: string, text: string) => {
    if (!open || proc.exitCode !== null || proc.signalCode !== null) return false;
    try {
      stdin!.write(JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid: id }) + "\n");
      void Promise.resolve(stdin!.flush()).catch(() => {}); // it died meanwhile: the message stays unread, and the run ends
    } catch {
      return false;
    }
    unread.add(id);
    return true;
  };
  const first = crypto.randomUUID();
  if (stdin) {
    send(first, o.prompt);
    unread.delete(first); // the prompt isn't a message to wait for
  }

  const done = (async (): Promise<RunResult> => {
    let final: any;
    const answers: string[] = []; // every answer: a background task that ends can wake it for another one
    const denials = new Map<string, Denial>();
    let tasks: { id: string; description: string }[] = []; // the background tasks running now
    const timeouts = new Map<string, number>(); // Bash tool_use id → the timeout it asked for (ms)
    const stopsAt = new Map<string, number>(); // background task id → when Claude Code stops it (its Bash timeout)
    let linger: Timer | undefined;
    let answered = false; // and not woken since
    let midTurn = false; // a turn has started, and its result isn't in
    let turnError: string | undefined; // the last turn's, when it ended in an error
    let readThisTurn: string[] = []; // messages read since the last result
    let last = ""; // the last answer
    let good = false; // a turn ended in a good result, even one without text
    // The turns with the prompt or a message that ended in an error, whatever came after.
    const failed = { errors: [] as string[], messages: [] as string[], prompt: false };
    let leftRunning: string[] | undefined;
    let closedAfter = 0;
    let lastText = "";
    let context: number | undefined;
    let firstInput: number | undefined;
    let model: string | undefined;
    let buf = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev: any;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        // Compacting takes a while (more on a big conversation): say so, or the turn looks stuck.
        if (ev.type === "system" && ev.subtype === "status" && ev.status === "compacting") o.onActivity("compacting the conversation");
        if (ev.subtype === "background_tasks_changed")
          tasks = (ev.tasks ?? []).map((t: any) => ({ id: String(t.task_id), description: String(t.description || "a background task") }));
        if (ev.subtype === "task_started" && timeouts.has(ev.tool_use_id)) stopsAt.set(String(ev.task_id), Date.now() + timeouts.get(ev.tool_use_id)!);
        if (answered && (ev.subtype === "init" || ev.type === "assistant" || ev.isReplay)) {
          // A background task that ended, or a message, woke it: it's working again.
          answered = false;
          clearTimeout(linger);
          o.onAnswered?.(undefined);
        }
        // A background subagent's own steps, after the answer, aren't another turn of the job.
        if (ev.subtype === "init" || ev.isReplay || (ev.type === "assistant" && !ev.parent_tool_use_id)) midTurn = true;
        if (ev.type === "user" && ev.isReplay) {
          if (ev.uuid === first) o.onPromptRead?.();
          else if (unread.delete(ev.uuid)) {
            readThisTurn.push(ev.uuid);
            o.onMessageRead?.(ev.uuid);
          }
          continue;
        }
        if (ev.type === "assistant") {
          const u = ev.message?.usage;
          if (!ev.parent_tool_use_id && ev.message?.model && ev.message.model !== "<synthetic>") model ??= ev.message.model;
          if (u && !ev.parent_tool_use_id) {
            const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
            firstInput ??= input;
            context = input + (u.output_tokens ?? 0);
          }
          for (const c of ev.message?.content ?? []) {
            if (c.type === "tool_use") {
              if (c.name === "Bash" && Number(c.input?.timeout) > 0) timeouts.set(c.id, Number(c.input.timeout));
              o.onActivity(describeTool(c.name, c.input));
              if (!ev.parent_tool_use_id) o.onTool?.(c.name, c.input ?? {});
            }
            if (c.type === "text" && c.text.trim()) {
              lastText = c.text;
              if (!ev.parent_tool_use_id) o.onText?.(c.text);
            }
          }
        } else if (ev.type === "user" && !ev.parent_tool_use_id && o.onToolResult) {
          for (const c of ev.message?.content ?? []) {
            if (c.type !== "tool_result") continue;
            const text = typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x.text ?? "").join("\n");
            o.onToolResult(text, !!c.is_error);
          }
        } else if (ev.type === "rate_limit_event") readUsage(ev.rate_limit_info);
        else if (ev.type === "result") {
          const firstResult = !final;
          final = ev;
          midTurn = false;
          const text = String(ev.result ?? "").trim();
          if (text && !ev.is_error) {
            last = text;
            if (!answers.includes(text)) answers.push(text);
          }
          turnError = ev.is_error ? text || (ev.errors ?? []).join("\n") || String(ev.subtype ?? "error") : undefined;
          if (!ev.is_error) good = true;
          else if (firstResult || readThisTurn.length) {
            if (firstResult) failed.prompt = true;
            failed.errors.push(turnError!);
            failed.messages.push(...readThisTurn);
          }
          readThisTurn = [];
          for (const d of ev.permission_denials ?? []) addDenial(denials, d.tool_name, d.tool_input);
          // Claude Code exits only once stdin is closed. A message it hasn't read yet starts another turn right after this
          // answer, so then it stays open for that turn (the timer below still ends it if none comes).
          if (!unread.size) closeInput();
          // Done. If what it left running keeps the process open, close it after a while: the answer is in.
          answered = true;
          clearTimeout(linger);
          const running = tasks.map((t) => t.description);
          const wait = waitAfterAnswer(tasks.map((t) => stopsAt.get(t.id)));
          linger = setTimeout(() => {
            leftRunning = running.length ? running : ["a background process"];
            closedAfter = wait;
            stopTree(proc);
          }, wait);
          if (!unread.size) o.onAnswered?.(running, Date.now() + wait, tasks.some((t) => stopsAt.has(t.id)));
        }
      }
    }
    await proc.exited;
    closeInput();
    clearTimeout(linger);
    const exitError = async () => (await new Response(proc.stderr).text()).trim() || `claude exited with code ${proc.exitCode}`;
    if (!final) return { text: await exitError(), sessionId, isError: true, denials: [] };
    // It ended in the middle of a turn, or with a message still waiting for one.
    const exit = midTurn || (unread.size && turnError === undefined) ? await exitError() : undefined;
    const errors = [...new Set([...failed.errors, ...(turnError !== undefined && !midTurn ? [turnError] : [])])];
    const cutOff = good && (errors.length || exit !== undefined) ? { errors, exit, messages: [...failed.messages, ...readThisTurn, ...unread], prompt: failed.prompt } : undefined;
    const u = final.usage ?? {};
    const inputTotal = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    return {
      text: answers.length || cutOff ? answers.join("\n\n") : String(final.result ?? lastText ?? "").trim(),
      sessionId: final.session_id ?? sessionId,
      isError: !answers.length && !!final.is_error,
      cost: runCost(final.session_id ?? sessionId, final.total_cost_usd, o.resume),
      sessionCost: final.total_cost_usd,
      model,
      tokens: inputTotal + (u.output_tokens ?? 0),
      inputTotal,
      cacheRead: u.cache_read_input_tokens ?? 0,
      context,
      firstInput,
      denials: [...denials.values()],
      answered: answers.length > 0,
      ...(last && { last }),
      ...(cutOff && { cutOff }),
      ...(leftRunning && { leftRunning, closedAfter }),
    };
  })();

  return { done, send, stop: () => stopTree(proc) };
}

/**
 * A stub job's session file, in Claude Code's format and place (under the stub's own projects folder), a step at a time,
 * so the transcript panel has something to follow. "stub-slow" in the brief makes it 30 steps, about 20 seconds. True
 * when it stopped because you're heading out; with "stub-deaf" in the brief it never reads that request.
 */
async function writeStubSession(o: RunOptions, stopped: () => boolean, inbox: { id: string; text: string }[]): Promise<boolean> {
  const dir = join(STUB_PROJECTS, projectSlug(o.cwd));
  const file = join(dir, `${o.sessionId}.jsonl`);
  const subs = join(dir, o.sessionId, "subagents");
  mkdirSync(subs, { recursive: true });
  const line = (type: "user" | "assistant", content: unknown, extra: object = {}) =>
    JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content }, ...extra }) + "\n";
  const put = (f: string, text: string) => appendFileSync(f, text);
  put(file, line("user", o.prompt.slice(0, 600)));
  const rounds = /stub-slow/.test(o.prompt) ? 30 : 3;
  for (let i = 1; i <= rounds && !stopped(); i++) {
    await Bun.sleep(i === 1 ? 300 : 650);
    if (i === 1 && !stopped()) o.onPromptRead?.();
    for (const m of stopped() ? [] : inbox.splice(0)) {
      if (m.text === SAVE_PROMPT && /stub-deaf/.test(o.prompt)) continue;
      // As Claude Code saves a message that arrives mid-turn.
      put(file, JSON.stringify({ type: "attachment", timestamp: new Date().toISOString(), attachment: { type: "queued_command", commandMode: "prompt", prompt: m.text } }) + "\n");
      o.onMessageRead?.(m.id);
      if (m.text === SAVE_PROMPT) return true;
    }
    put(file, line("assistant", [{ type: "text", text: `step ${i}: looking at **README.md** and running a command.` }]));
    put(file, line("assistant", [{ type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: `git log -n ${i}` } }]));
    await Bun.sleep(250);
    put(file, line("user", [{ type: "tool_result", tool_use_id: `toolu_${i}`, content: `commit ${i}\n`.repeat(i * 3) }]));
    if (i === 2) {
      // A subagent: its own file, tied to the tool call by its meta file.
      writeFileSync(join(subs, "agent-a1b2c3d4e5.meta.json"), JSON.stringify({ toolUseId: "toolu_sub", description: "Look at the logs" }));
      put(file, line("assistant", [{ type: "tool_use", id: "toolu_sub", name: "Agent", input: { description: "Look at the logs", prompt: "Read the logs." } }]));
      const inner = join(subs, "agent-a1b2c3d4e5.jsonl");
      put(inner, line("user", "Read the logs.", { isSidechain: true }));
      put(inner, line("assistant", [{ type: "tool_use", id: "toolu_in", name: "Read", input: { file_path: "app.log" } }], { isSidechain: true }));
      put(inner, line("user", [{ type: "tool_result", tool_use_id: "toolu_in", content: "all quiet" }], { isSidechain: true }));
      put(file, line("user", [{ type: "tool_result", tool_use_id: "toolu_sub", content: "nothing odd in the logs" }]));
    }
  }
  put(file, line("assistant", [{ type: "text", text: "done: nothing to change." }]));
  return false;
}

/** What a stub job was refused ("stub-permission: Write /a; Bash ls"), by session: it's refused that again until it's allowed. */
const stubRefused = new Map<string, Denial[]>();

/** HARMONIA_STUB=1: canned replies, for trying the UI without spending a run. */
function stubRun(o: RunOptions): Run {
  let stopped = false;
  let working = !!o.onMessageRead;
  const inbox: { id: string; text: string }[] = [];
  const lastLine = o.prompt.trim().split("\n").filter((l) => l.startsWith("[")).pop() ?? "";
  const done = (async (): Promise<RunResult> => {
    // "stub-slow": a hold-on line, then a tool call, then 4 s of work, so the line shows.
    if (/stub-slow/.test(lastLine)) (o.onText?.("checking"), o.onTool?.("Bash", { command: "git log" }), await Bun.sleep(4000));
    o.onActivity("Read: README.md");
    let saved = false;
    if (!o.chat && !o.mode && !o.ephemeral) saved = await writeStubSession(o, () => stopped, inbox);
    else await Bun.sleep(900);
    working = false;
    o.onActivity("Bash: git status");
    await Bun.sleep(900);
    const base = { sessionId: o.sessionId, isError: false, cost: 0.004, tokens: 21000, inputTotal: 20800, cacheRead: o.resume ? 20000 : 0, context: 21000 };
    if (stopped) return { ...base, text: "(stopped)", denials: [] };
    const asks = lastLine.match(/stub-permission: (.+)/)?.[1];
    if (asks && !o.chat) {
      const denials = new Map<string, Denial>();
      for (const a of asks.split(";")) {
        const [tool, ...rest] = a.trim().split(" ");
        addDenial(denials, tool, { command: rest.join(" ") });
      }
      stubRefused.set(o.sessionId, [...denials.values()]);
    }
    const refused = (stubRefused.get(o.sessionId) ?? []).filter((d) => !o.allowedTools.includes(d.rule));
    if (!o.chat && /stub-fail/.test(o.prompt)) return { ...base, isError: true, text: "(stub) The connection dropped.", denials: [] };
    if (saved && /stub-report-heading/.test(o.prompt)) return { ...base, text: "PAUSED\nOne step left.\n\n## FINISHED\nThe first step.", denials: [] };
    if (saved) return { ...base, text: "PAUSED\n(stub) Done: read the README and the log. Left: the change itself. Nothing is half done.", denials: refused };
    // "stub-open": the job has answered, and a dev server it started keeps it open until it's stopped. "stub-wait": what
    // it started are tests, and it goes on once they end.
    const waits = /stub-wait/.test(o.prompt);
    if (!o.chat && (waits || /stub-open/.test(o.prompt))) {
      const text = waits ? "(stub) The tests are running. I'll report when they're done." : "(stub) All done, and the server is up.";
      o.onText?.(text);
      o.onAnswered?.([waits ? "bun test" : "bun dev"], Date.now() + LINGER_MS, waits);
      while (!stopped) await Bun.sleep(50);
      return { ...base, text, answered: true, denials: [] };
    }
    if (o.chat && o.prompt.includes(OUT_NOTE)) return { ...base, text: "(stub) Noted. I'll start nothing now.", denials: [] };
    if (o.chat && lastLine.includes("(event)") && /finished|failed/.test(lastLine))
      return { ...base, text: "(stub) The job is done. Report's in the card above.", denials: [] };
    if (/stub-react/.test(lastLine)) return { ...base, text: "👍", denials: [] };
    if (/stub-tools/.test(lastLine) && o.chat) {
      const env = JSON.parse(o.chat.mcpConfig).mcpServers?.team?.env ?? {};
      const r = await fetch(`${env.HARMONIA_URL}/api/turn/${env.HARMONIA_TURN}/request_tool`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tools: ["outlook_email_search"], reason: "(stub) to look up the customer's last email" }),
      });
      const j: any = await r.json().catch(() => ({}));
      return { ...base, text: `(stub) I asked for a tool: ${j.text ?? j.error ?? r.status}`, denials: [] };
    }
    if (/stub-bubbles/.test(lastLine)) return { ...base, text: "found it\n---\n`paths.ts:36` defaults to the home folder\n---\nwant me to change it?", denials: [] };
    if (o.chat && /\bjob\b/i.test(lastLine)) return { ...base, text: "(stub) On it, I started a job.", denials: [] };
    if (refused.length) return { ...base, text: `(stub) I was refused ${refused.map((d) => d.summary).join(", ")}. Can I?`, denials: refused };
    if (/stub-permission/.test(lastLine) && !asks && !o.allowedTools.length)
      return { ...base, text: "I need to run the tests for this, can I?", denials: [{ tool: "Bash", rule: "Bash(bun test)", summary: "Bash: bun test" }] };
    const attached = [...o.prompt.matchAll(/^ {2}attached file: (.+) \(/gm)].map((m) => m[1].split("/").pop());
    if (o.chat && attached.length) return { ...base, text: `(stub) Got ${attached.length === 1 ? "the file" : `${attached.length} files`}: ${attached.map((n) => `\`${n}\``).join(", ")}`, denials: [] };
    if (o.agentId === "emily" && /design/i.test(lastLine))
      return { ...base, text: "On it. **@Leo** can you sketch this one?", denials: [] };
    if (o.agentId === "leo")
      return { ...base, text: `Two ways to do it:\n\n| Option | Cost | Risk |\n|---|---|---|\n| A. Re-encode on upload | low | low |\n| B. Strip scripts | medium | breaks signed docs |\n\nI'd go with **A**. @${USER_NAME}, OK to hand it to @Elliot?`, denials: [] };
    return { ...base, text: `(stub) Got it, ${o.agentId} here. I read: \`${lastLine.slice(0, 60)}\``, denials: [] };
  })();
  return { done, stop: () => (stopped = true), send: (id, text) => working && !stopped && !!inbox.push({ id, text }) };
}
