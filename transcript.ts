// A job's transcript, read from the session file Claude Code keeps (~/.claude/projects/<folder>/<sessionId>.jsonl).
// The page asks for it by byte offset while the job runs: a request reads what was appended since the last one.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { setting } from "./env";
import { CLI_PROJECTS, STUB_PROJECTS, projectSlug } from "./projects";
import { describeTool } from "./runner";

export type Entry = (
  | { k: "prompt"; text: string; ts?: string } // a user turn: the brief, a resume prompt, Harmonia's events
  | { k: "text"; text: string; ts?: string } // what the assistant said
  | { k: "tool"; id: string; name: string; summary: string; input: string; ts?: string } // input: JSON, clipped
  | { k: "result"; id: string; text: string; isError: boolean; more: number; ts?: string } // more: characters cut off
  | { k: "compact"; ts?: string } // the conversation was compacted here
  | { k: "note"; text: string } // something Harmonia says about the file itself
) & { at?: number }; // ts: the line's own timestamp, absent when it has none. at: the byte its line begins at, so the page can be cut between lines and "Load earlier" still meets it

export type Page = {
  entries: Entry[];
  offset: number; // where the next request reads from (?after=)
  start: number; // where this page begins; above 0 means there is earlier text (?before=)
  size: number;
  missing?: true;
  unreadable?: true; // the file is there but couldn't be read
  reset?: true; // the file is shorter than the offset asked for: this is it again from the end, so start the list over
  subs?: Record<string, string>; // tool call id → the id of the subagent it started (?sub=)
};

const WINDOW = 1 << 20; // read per poll
const TAIL = 2 << 20; // read when it opens, and per "Load earlier"
const MAX_LINE = 8 << 20; // a longer line is skipped: one tool result of several MB is a normal thing to find
const CLIP = { text: 20_000, input: 4_000, summary: 160, result: 2_000 };

/** The folder holding the session files: Claude Code's, or the stub's own. */
export const projectsRoot = () => (setting("STUB") ? STUB_PROJECTS : CLI_PROJECTS);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGENT_ID = /^[A-Za-z0-9]{6,40}$/;
const found = new Map<string, string>();

/** A real path under the root, or nothing: a symlink inside the projects folder can't lead out of it. */
function inside(root: string, path: string): string | undefined {
  try {
    const real = realpathSync(path);
    return real.startsWith(realpathSync(root) + sep) ? real : undefined;
  } catch {
    return undefined;
  }
}

/** A job's session file. Nothing from a request goes into the path: the id comes from the stored job and must be a UUID. */
export function sessionFile(cwd: string, sessionId: string, root = projectsRoot()): string | undefined {
  if (!UUID.test(sessionId)) return;
  const key = `${root}\0${sessionId}`;
  const known = found.get(key);
  if (known && existsSync(known)) return known;
  found.delete(key);
  const name = `${sessionId}.jsonl`;
  let path = join(root, projectSlug(cwd), name);
  if (!existsSync(path)) {
    // The channel's folder changed since the job, or Claude Code named the folder another way.
    let dirs: string[] = [];
    try {
      dirs = readdirSync(root);
    } catch {}
    const dir = dirs.find((d) => existsSync(join(root, d, name)));
    if (dir === undefined) return;
    path = join(root, dir, name);
  }
  const real = inside(root, path);
  if (real) found.set(key, real);
  return real;
}

/** The subagents a session started: tool call id → agent id. Claude Code keeps each one's steps in its own file. */
export function subagents(file: string): Record<string, string> {
  const dir = join(file.replace(/\.jsonl$/, ""), "subagents");
  const out: Record<string, string> = {};
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => /^agent-[A-Za-z0-9]+\.meta\.json$/.test(n)).slice(0, 300);
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const meta = JSON.parse(readFileSync(join(dir, n), "utf8"));
      if (typeof meta.toolUseId === "string") out[meta.toolUseId] = n.slice(6, -10);
    } catch {}
  }
  return out;
}

/** One subagent's session file, given the main file (already checked) and an agent id from the request. */
export function subagentFile(file: string, agentId: string, root = projectsRoot()): string | undefined {
  if (!AGENT_ID.test(agentId)) return;
  const path = join(file.replace(/\.jsonl$/, ""), "subagents", `agent-${agentId}.jsonl`);
  return existsSync(path) ? inside(root, path) : undefined;
}

// eslint-disable-next-line no-control-regex
const NOISE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|[\x00-\x08\x0b\x0c\x0e-\x1f]/g;
const clean = (s: string) => s.replace(NOISE, "");
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? b.text : b?.type === "image" ? "[image]" : "")).filter(Boolean).join("\n");
}

/** What one line of the file shows. Anything it doesn't know is skipped: the format is Claude Code's, and it grows. */
function entriesOf(line: any, sub: boolean): Entry[] {
  // A message that reached the session while it worked (message_job) is kept as an attachment, not a user turn.
  const queued = line?.type === "attachment" && line.attachment?.type === "queued_command" && line.attachment.commandMode === "prompt" ? line.attachment.prompt : undefined;
  if (typeof queued === "string" && queued.trim() && (sub || !line.isSidechain))
    return [{ k: "prompt", text: clip(clean(queued), CLIP.text), ts: typeof line.timestamp === "string" ? line.timestamp : undefined }];
  if (line?.type !== "user" && line?.type !== "assistant") return [];
  // A subagent's steps show under its own tool call, from its own file. Older files keep them in this one: skip those.
  if (!sub && (line.isSidechain || line.parent_tool_use_id)) return [];
  if (line.isMeta) return [];
  const ts = typeof line.timestamp === "string" ? line.timestamp : undefined;
  if (line.isCompactSummary) return [{ k: "compact", ts }];
  const c = line.message?.content;
  const out: Entry[] = [];
  if (typeof c === "string") {
    if (c.trim()) out.push({ k: line.type === "user" ? "prompt" : "text", text: clip(clean(c), CLIP.text), ts });
    return out;
  }
  if (!Array.isArray(c)) return out;
  for (const b of c) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) out.push({ k: line.type === "user" ? "prompt" : "text", text: clip(clean(b.text), CLIP.text), ts });
    else if (b.type === "image" && line.type === "user") out.push({ k: "prompt", text: "[image]", ts });
    else if (b.type === "tool_use" && typeof b.id === "string") {
      const name = String(b.name ?? "").replace(/^mcp__.*?__/, "");
      const described = describeTool(String(b.name ?? ""), b.input && typeof b.input === "object" ? b.input : {});
      let input = "";
      try {
        input = JSON.stringify(b.input ?? {}, null, 1) ?? "";
      } catch {}
      out.push({ k: "tool", id: b.id, name, summary: clip(clean(described.slice(name.length + 2)), CLIP.summary), input: clip(clean(input), CLIP.input), ts });
    } else if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
      const text = clean(resultText(b.content));
      out.push({ k: "result", id: b.tool_use_id, text: clip(text, CLIP.result), isError: !!b.is_error, more: Math.max(0, text.length - CLIP.result), ts });
    }
  }
  return out;
}

const mb = (n: number) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const bytes = async (file: string, from: number, to: number) => Buffer.from(await Bun.file(file).slice(from, to).arrayBuffer());

/**
 * The whole lines in [from, from + max), up to the size. A half-written last line stays for the next request (next
 * stops before it). A line longer than MAX_LINE is skipped, so one giant tool result can't stall the reading.
 */
async function readLines(file: string, from: number, size: number, max: number) {
  let want = max;
  let buf: Buffer;
  let whole = false; // the last line had no newline, and one was added here
  for (;;) {
    buf = await bytes(file, from, Math.min(size, from + want));
    // A last line with no newline yet is still being written, unless it is whole JSON already: then it is the end of a file
    // that was written without one, and waiting would hide it for good.
    if (from + buf.length >= size && buf.length && buf[buf.length - 1] !== 10) {
      const rest = buf.subarray(buf.lastIndexOf(10) + 1);
      try {
        JSON.parse(rest.toString("utf8").replace(/^\ufeff/, ""));
        buf = Buffer.concat([buf, Buffer.from("\n")]);
        whole = true;
      } catch {}
    }
    const nl = buf.lastIndexOf(10);
    if (nl >= 0) {
      const lines = buf.subarray(0, nl);
      const at: number[] = [];
      for (let i = 0; i <= lines.length; ) {
        at.push(from + i);
        const j = lines.indexOf(10, i);
        if (j < 0) break;
        i = j + 1;
      }
      return { lines: lines.toString("utf8").split("\n"), at, next: whole ? from + nl : from + nl + 1, skipped: 0 };
    }
    if (from + buf.length >= size) return { lines: [], at: [], next: from, skipped: 0 }; // still being written
    if (want >= MAX_LINE) break;
    want = Math.min(MAX_LINE, want * 4);
  }
  for (let at = from + buf.length; at < size; ) {
    const chunk = await bytes(file, at, Math.min(size, at + WINDOW));
    const i = chunk.indexOf(10);
    if (i >= 0) return { lines: [], at: [], next: at + i + 1, skipped: at + i + 1 - from };
    at += chunk.length;
  }
  return { lines: [], at: [], next: from, skipped: 0 };
}

/** The first line start at or after `at` (below `limit`): the byte after the next newline, looking from at - 1. */
async function lineStart(file: string, at: number, limit: number): Promise<number> {
  if (at <= 0) return 0;
  for (let pos = at - 1; pos < limit; ) {
    const chunk = await bytes(file, pos, Math.min(limit, pos + WINDOW));
    if (!chunk.length) break;
    const i = chunk.indexOf(10);
    if (i >= 0) return pos + i + 1;
    pos += chunk.length;
  }
  return limit;
}

/** Where the line that ends at `to` (a line start) begins: back past newlines, a window at a time. */
async function lineBefore(file: string, to: number): Promise<number> {
  for (let end = to - 1; end > 0; ) {
    const from = Math.max(0, end - WINDOW);
    const i = (await bytes(file, from, end)).lastIndexOf(10);
    if (i >= 0) return from + i + 1;
    end = from;
  }
  return 0;
}

function parse(lines: string[], at: number[], skipped: number, sub: boolean): Entry[] {
  const out: Entry[] = [];
  for (const [i, l] of lines.entries()) {
    if (!l) continue;
    try {
      out.push(...entriesOf(JSON.parse(l.charCodeAt(0) === 0xfeff ? l.slice(1) : l), sub).map((e) => ({ ...e, at: at[i] }))); // a BOM would hide the first line
    } catch {} // a bad line is skipped
  }
  if (skipped) out.push({ k: "note", text: `A line of ${mb(skipped)} was too long to show and was skipped.` });
  return out;
}

/**
 * One page of a session file. Neither `after` nor `before`: the end of it (the last 2 MB). `after`: what was appended
 * since (the offset an earlier page gave). `before`: the 2 MB before a page's start. `sub`: it's a subagent's file.
 */
export async function readTranscript(file: string, after?: number, before?: number, sub = false): Promise<Page> {
  const size = Bun.file(file).size;
  if (before !== undefined) {
    const to = Math.min(before, size);
    const start = await lineStart(file, Math.max(0, to - TAIL), to);
    if (start >= to && to > 0) {
      // The one line before `to` is longer than a page: step over it, or "Load earlier" would give nothing for ever.
      const from = await lineBefore(file, to);
      // Live reading shows a line up to MAX_LINE, so this does too; only a longer one is skipped, with a note.
      if (to - from <= MAX_LINE) {
        const r = await readLines(file, from, to, to - from);
        return { entries: parse(r.lines, r.at, r.skipped, sub), offset: to, start: from, size };
      }
      return { entries: parse([], [], to - from, sub), offset: to, start: from, size };
    }
    const r = await readLines(file, start, to, to - start);
    return { entries: parse(r.lines, r.at, r.skipped, sub), offset: to, start, size };
  }
  if (after !== undefined && after <= size) {
    const r = await readLines(file, after, size, WINDOW);
    return { entries: parse(r.lines, r.at, r.skipped, sub), offset: r.next, start: after, size };
  }
  const start = await lineStart(file, Math.max(0, size - TAIL), size);
  const r = await readLines(file, start, size, size - start);
  const entries = parse(r.lines, r.at, r.skipped, sub);
  return { entries, offset: r.next, start, size, ...(after !== undefined && { reset: true as const }) };
}
