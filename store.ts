import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./paths";
import type { Attachment } from "./attachments";
import type { AskQuestion } from "./ask-split";

export type Message = {
  id: string;
  ts: number;
  author: string; // "user" | teammate id | "system" | "guest" (someone else in a linked Slack conversation: context, never wakes anyone)
  text: string;
  kind?: "text" | "permission" | "error" | "job" | "status" | "tools";
  meta?: {
    guest?: { name: string; slackId?: string; aadId?: string }; // author "guest": who wrote it (aadId: in Microsoft Teams, before the Slack bridge)
    via?: "slack" | "teams"; // written in Slack (so the bridge doesn't send it back there), or in Microsoft Teams before it
    slack?: SlackRef; // the same message in the linked Slack conversation (for replies, reactions and cards there)
    replyTo?: { id: string; author: string; text: string }; // user messages: the message this one answers (text clipped)
    answers?: string; // teammate messages: the message its turn was woken for (Slack puts it in that message's thread)
    files?: Attachment[]; // files attached to it (attachments.ts): yours, from the app or Slack, or a guest's in Slack
    voice?: { language: string }; // a voice note from Slack: its text is what was said, in this language (voice.ts)
    sender?: { id: string; name: string }; // author "user": posted for you by an outside app through /mcp (senders.ts)
    interim?: boolean; // a teammate's "checking…" line before it used a tool; no notification
    reactions?: { by: string; emoji: string }[]; // a teammate's emoji-only reply lands here, on the message it answered
    // A teammate's message that @mentions you: it waits on you while open (the "Waiting on you" panel). Closed by
    // your reply or reaction, your plain answer to the teammate that asked last, or Done in the panel. questions: the
    // separate questions Mozart found in it (ask-split.ts), once asked; [] when it asks one thing.
    ask?: { open: boolean; closedAt?: number; why?: string; tidied?: boolean; kept?: boolean; questions?: AskQuestion[] };
    toolRequest?: {
      agentId: string;
      tools: { name: string; grants: string[] }[]; // grants: the names that go in the agent's allowlist
      reason: string;
      status: "pending" | "approved" | "denied";
    };
    cost?: number;
    tokens?: number;
    cached?: number; // share of the turn's input read from the prompt cache (0–1)
    routedTo?: string[]; // the teammates Mozart (or a rule) woke after this message; [] = nobody
    routeReact?: string[]; // user messages: the teammates Mozart had react to it instead of answering (meta.reactions)
    feedbackFor?: string; // user messages: feedback for this teammate on the replyTo message (it amends its rules)
    routeWhy?: string;
    routeBy?: "mozart" | "rule"; // who decided routedTo: the channel's Mozart, or a rule when Mozart failed or isn't running
    jobId?: string; // kind "job": the card for that job
    headingOut?: number; // author "system": the list of what stopped for the "Heading out" that began then (Team.sendStopped)
    outNote?: { since: number; step: "closing" | "closed" | "all" }; // kind "status": what "Heading out" says in the chats (Team.tellClosed), and which one it was
    retried?: boolean; // kind "error": Try again was used
    // author "system": the chat paused after too many handoffs. `agents`: the teammates it held back, which Continue wakes,
    // each with the message it was woken for (its answer goes in that one's Slack thread). "replied": you wrote first.
    // `seen`: what it had read in the channel then (-1: nothing); Continue skips it if that has moved. Older pauses kept plain ids.
    paused?: { agents: ({ id: string; cause?: string; seen?: number } | string)[]; status: "pending" | "continued" | "replied" };
    permission?: {
      agentId: string;
      jobId?: string; // set when a job (not the chat itself) was blocked
      tool: string;
      rule: string;
      summary: string;
      covers?: string; // what the Allow buttons cover beyond this request (allowCovers), for the card to say
      status: "pending" | "once" | "always" | "denied";
    };
  };
};

/** A message in Slack: its conversation, its ts, and the thread it's in (the thread's first message), if any. */
export type SlackRef = { channel: string; ts: string; thread?: string };

/** A job: a Claude Code session a teammate started for real work. Chat-mode runs from before 2026-11-17 are kind "chat". */
/** `approved`: what the user has said yes to since the brief. `read`: the job has it. */
export type JobMessage = { id: string; at: number; text: string; approved?: string[]; read?: boolean };

export type Job = {
  id: string;
  kind: "job" | "chat";
  agentId: string;
  sessionId: string;
  title: string;
  brief: string;
  status: "running" | "done" | "failed" | "stopped" | "blocked";
  startedAt: number;
  endedAt?: number;
  activity?: string;
  lastText?: string; // the job's latest narration, for its status updates
  cost: number;
  report?: string;
  messages?: JobMessage[]; // what its chat side sent it while it ran (message_job)
  unreadPrompt?: string; // what its last run was told, without those messages, until the run has read it: one stopped before that is told it again
  allowed: string[]; // permission rules granted to this job
  allowedMeanwhile?: string[]; // the rules you allowed while it was running: it runs again with them once that run ends
  denied?: { rule: string; summary: string }[]; // what you denied since its last run began: refused that again, it posts no new card
  feedback?: boolean; // a feedback job: the teammate amending its own rules (its title quotes the feedback)
  size?: "small"; // older jobs: ran at Sonnet and medium effort (SMALL_JOB); kept when continued
  model?: string; // the model the job runs on ("sonnet", "opus"): the teammate's pick, else its agent file's; kept when continued
  permissionMode?: PermissionMode; // what it last ran under, so its card can say so when that wasn't the default
  baseline?: number; // input tokens of its first API call: what a job carries before it has done anything
};

export const CHANNEL_STATUSES = ["inProgress", "waiting", "later", "archived"] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

/** How much a channel's jobs may do without asking. Claude Code's own names: bypassPermissions, acceptEdits, default. */
export const PERMISSION_MODES = ["bypass", "acceptEdits", "ask"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export const CLAUDE_PERMISSION_MODE: Record<PermissionMode, string> = { bypass: "bypassPermissions", acceptEdits: "acceptEdits", ask: "default" };

export type Channel = {
  id: string;
  name: string;
  cwd: string;
  createdAt: number;
  sessions?: Record<string, string>; // unused since the chat sessions moved to TeamAgents
  lastSeen: Record<string, number>; // teammate id → message count when it last read this channel
  allowedTools: string[]; // "Always in this channel" permission rules
  permissionMode?: PermissionMode; // unset = the machine's default (see defaultPermissionMode in team.ts)
  waitingOn?: string; // teammate that asked the user a question
  task?: { id: string; url: string }; // the ClickUp task this channel is about
  status?: ChannelStatus; // your tag for the channel; "archived" makes it read-only and nobody is woken in it
  statusAt?: number;
  archivedAt?: number; // older builds: same as status "archived"
  jobs: Job[];
  nextJob: number;
  mozart?: MozartSession; // the channel's coordinator (mozart.ts)
  dm?: string; // a DM with this teammate: only it is here, only it is woken, and Mozart stays out
};

/** A channel's Mozart: its own Haiku session, which reads the channel and decides who answers each message. */
export type MozartSession = {
  sessionId: string;
  createdAt: number;
  seen: number; // message count when it last read the channel
  turns: number;
  context?: number; // tokens in its conversation after the last turn
  cost: number;
};

/** A teammate's chat session in the TeamAgents project, shared by every channel. */
export type AgentSession = {
  sessionId: string;
  createdAt: number;
  lastAt?: number;
  turns: number;
  cost: number; // Claude Code's cost estimate, summed
  context?: number; // tokens in the conversation after the last turn
  cacheRead: number; // input tokens read from the prompt cache, summed
  inputTotal: number; // all input tokens (fresh + cache write + cache read), summed
};


const MSG_DIR = join(DATA, "messages");
const SESSIONS = join(DATA, "chat-sessions.json");
mkdirSync(MSG_DIR, { recursive: true });

/**
 * Reads a JSON file. A missing file gives the fallback. A file that exists but can't be parsed (a crash cut a save short)
 * is copied aside as `<name>.corrupt-<time>` and never overwritten with the fallback silently: `fatal` files stop the
 * server with a message, the others load as the fallback and log a line.
 */
const readJson = <T>(path: string, fallback: T, fatal = false): T => {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    const copy = `${path}.corrupt-${Date.now()}`;
    try {
      copyFileSync(path, copy);
    } catch {}
    if (fatal) {
      console.error(
        `
Harmonia can't start: ${path} is damaged (${(e as Error).message}).
` +
          `A copy of it is at ${copy}.
` +
          `Repair the file, or delete it to start without it, then start Harmonia again.
`,
      );
      process.exit(1);
    }
    console.error(`[store] ${path} is damaged (${(e as Error).message}); a copy is at ${copy}. Loading it as empty.`);
    return fallback;
  }
};

/** A save that a crash cut short leaves `<name>.tmp` next to the real file: it is never read, so just remove it. */
for (const dir of [DATA, MSG_DIR]) {
  for (const f of readdirSync(dir)) {
    if (f.endsWith(".json.tmp")) try { unlinkSync(join(dir, f)); } catch {}
  }
}

export const channels = new Map<string, Channel>(
  readJson<Channel[]>(join(DATA, "channels.json"), [], true).map((c) => {
    c.jobs ??= [];
    if (c.archivedAt && !c.status) Object.assign(c, { status: "archived", statusAt: c.archivedAt });
    delete c.archivedAt;
    c.nextJob ??= 1;
    // A job can't still be running after a restart: its process went with the old server. (After an update's restart,
    // Team.resumeAfterRestart starts the ones that were running again.)
    for (const j of c.jobs) if (j.status === "running") Object.assign(j, { status: "stopped", activity: undefined, endedAt: Date.now() });
    return [c.id, c];
  }),
);
export const messages = new Map<string, Message[]>();
/** True on the first start with TeamAgents chat sessions: every channel is then unread for every teammate. */
export const firstChatSessions = !existsSync(SESSIONS);
export const agentSessions: Record<string, AgentSession> = readJson(SESSIONS, {}, true);
for (const f of readdirSync(MSG_DIR)) {
  if (f.endsWith(".json")) messages.set(f.slice(0, -5), readJson<Message[]>(join(MSG_DIR, f), []));
}

// One write at a time per file, latest content wins. A save goes to `<name>.tmp` and is renamed over the file, so a crash
// leaves either the old file or the new one, never half of one.
const queues = new Map<string, Promise<unknown>>();
const unwritten = new Map<string, () => unknown>(); // saves asked for that aren't on disk yet
const writes = new Map<string, number>(); // how often each file was serialized, to tell a write that has been overtaken
const serialize = (path: string, data: () => unknown) => {
  writes.set(path, (writes.get(path) ?? 0) + 1);
  return JSON.stringify(data(), null, 1);
};
async function atomicWrite(path: string, data: () => unknown) {
  const tmp = `${path}.tmp`;
  const asked = unwritten.get(path);
  const text = serialize(path, data);
  const mine = writes.get(path);
  await Bun.write(tmp, text);
  // On Windows the rename can fail for a moment when something else (antivirus, a sync client) has the file open.
  for (let attempt = 1; ; attempt++) {
    if (writes.get(path) !== mine) return; // saveNow wrote something newer meanwhile
    try {
      renameSync(tmp, path);
      if (unwritten.get(path) === asked) unwritten.delete(path);
      return;
    } catch (e) {
      if (attempt >= 6) throw e;
      await new Promise((r) => setTimeout(r, 20 * attempt));
    }
  }
}
function write(path: string, data: () => unknown) {
  unwritten.set(path, data);
  const next = (queues.get(path) ?? Promise.resolve())
    .then(() => atomicWrite(path, data))
    .catch((e) => console.error(`[store] saving ${path} failed:`, e));
  queues.set(path, next);
}

/** Writes every save still in the queue right away, for when it has to be on disk before what comes next. False when one couldn't be. */
export function saveNow(): boolean {
  let ok = true;
  for (const [path, data] of unwritten) {
    const tmp = path.replace(/\.json$/, ".now.json.tmp"); // its own: a queued save may be writing the usual one
    try {
      writeFileSync(tmp, serialize(path, data));
      renameSync(tmp, path);
      unwritten.delete(path);
    } catch (e) {
      ok = false;
      console.error(`[store] saving ${path} failed:`, e);
    }
  }
  return ok;
}

export const saveAgentSessions = () => write(SESSIONS, () => agentSessions);
export const saveChannels = () => write(join(DATA, "channels.json"), () => [...channels.values()]);
export const saveMessages = (channelId: string) =>
  write(join(MSG_DIR, `${channelId}.json`), () => messages.get(channelId) ?? []);

/** What a new channel's name may be: English letters, digits, spaces and punctuation, with a letter or digit among them. */
export const CHANNEL_NAME = /^[\s!-~]*[A-Za-z0-9][\s!-~]*$/;
export const CHANNEL_NAME_ERROR = "Use English letters and numbers. No other alphabets, accents or emoji.";

export function createChannel(name: string, cwd: string, dm?: string): Channel {
  const slug = name.toLowerCase().replace(/[^\p{L}\d]+/gu, "-").replace(/^-|-$/g, "") || "channel";
  const ch: Channel = {
    id: `${slug}-${crypto.randomUUID().slice(0, 6)}`,
    name: slug,
    cwd,
    createdAt: Date.now(),
    lastSeen: {},
    allowedTools: [],
    jobs: [],
    nextJob: 1,
    ...(dm && { dm }),
  };
  channels.set(ch.id, ch);
  messages.set(ch.id, []);
  saveChannels();
  saveMessages(ch.id);
  return ch;
}

/** Your DM with a teammate, if you have one. */
export const dmOf = (agentId: string): Channel | undefined => [...channels.values()].find((c) => c.dm === agentId);

export function addMessage(channelId: string, m: Omit<Message, "id" | "ts">): Message {
  const msg: Message = { id: crypto.randomUUID(), ts: Date.now(), ...m };
  const list = messages.get(channelId) ?? [];
  list.push(msg);
  messages.set(channelId, list);
  saveMessages(channelId);
  return msg;
}
