import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLICKUP_TASK_PREFIX, DATA, DEFAULT_CWD, MOZART_DIR, TEAM_AGENTS, jobToolsCommand } from "./paths";
import { setting } from "./env";
import { dateText, dayLine, nowText, withDays } from "./dates";
import { attachmentPath, type Attachment } from "./attachments";
import { type Voice } from "./voice";
import { addTools, agentFile, memoryDir, readAgent } from "./agents";
import { resolveTools, suggestTools } from "./tool-catalog";
import { ROSTER, TRIAGE, USER_NAME, addressedAtStart, handoffs, mentions, nameOf, teammate } from "./roster";
import { decide } from "./mozart";
import { fingerprint, openAsks, parseTidy, snapshot, tidyPrompt, tidySystem } from "./ask-tidy";
import { mightAskSeveral, parseSplit, splitPrompt, splitSystem, type AskQuestion } from "./ask-split";
import { recordResult } from "./usage";
import { chatToolsFor, JOB_MODELS, quickAnswer, runAgent, SMALL_JOB, type Run, type RunResult } from "./runner";
import { sandboxActive } from "./sandbox";
import { parseTask } from "./tasks";
import { defaultPermissionMode, permissionModeOf } from "./permission-mode";
import { pauseAfterTurns } from "./setup";
import { RULES, APPROVALS, TEAM_RULES_FILE, chatPrompt, chatTitle, composeBrief, composeJobMessage, fill, jobPrompt, jobTitle, roster } from "./prompts";
import { HOLD_ON_AFTER, EMOJI_ONLY, NO_REPLY, allowCovers, bubbles, catchUpLines, clip, keepLanguage, line, placeOf, replyText, reportInChat, shownAs, time } from "./lines";
import { STATUS_EVERY_MS, etaWarning, readEta } from "./eta";
import { statusPrompt } from "./status-prompt";
import { BACK_NOTE, BACK_PROMPT, JUST_STARTED, OUT_NOTE, OUT_REFUSED, SAVE_PROMPT, SAVE_WITHIN, STOPPED_BY_YOU, allClosedText, closedText, closingText, goesOn, headingOutView, isOpen, listMessage, noWords, readHeadingOut, savedReport, unsure, writeHeadingOut, type HeadingOutView, type Route, type StoppedItem } from "./heading-out";
import {
  CLAUDE_PERMISSION_MODE,
  addMessage,
  agentSessions,
  channels,
  firstChatSessions,
  messages,
  saveAgentSessions,
  saveChannels,
  saveMessages,
  saveNow,
  type AgentSession,
  type Channel,
  type ChannelStatus,
  type Job,
  type Message,
  type JobMessage,
  type SlackRef,
} from "./store";
import { endLeftovers } from "./runs";

const STUB = !!setting("STUB");

// TEAM_AGENTS: the Claude Code project that holds the six chat sessions. Claude Code files a session (and its
// prompt cache) under the folder it started in, so every chat turn runs there, whatever the channel. Jobs run in
// the channel's folder.
export { DEFAULT_CWD, TEAM_AGENTS };

// What used to be defined here and is imported from this file elsewhere (server.ts, the tests).
export { parseTask, defaultPermissionMode, permissionModeOf, TEAM_RULES_FILE, chatPrompt, chatTitle, jobTitle };
export { OTHERS_MESSAGE_CHARS, REPORT_IN_CHAT, bubbles, catchUpLines, clipOthers, reportInChat } from "./lines";
export { etaWarning, readEta } from "./eta";

export type SessionView = AgentSession & {
  agentId: string;
  title: string;
  busyIn?: string; // channel id it's answering in
  activity?: string;
  queue: string[]; // channel ids waiting for it
};

export type Event =
  | { type: "message"; channelId: string; message: Message }
  | { type: "update"; channelId: string; message: Message }
  | { type: "activity"; channelId: string; agentId: string; status: string | null }
  | { type: "channel"; channel: Channel }
  | { type: "job"; channelId: string; job: Job }
  | { type: "sessions"; sessions: SessionView[] }
  | { type: "headingOut"; headingOut: HeadingOutView };

type Emit = (e: Event) => void;




// First start with TeamAgents chat sessions: they're new, so each teammate re-reads each channel's recent messages.
if (firstChatSessions) {
  for (const c of channels.values()) c.lastSeen = {};
  saveAgentSessions();
  saveChannels();
}

/** What a teammate's jobs run on when it picks no model: its agent file's ("inherit" leaves it to Claude Code). */
const jobModelOf = (agentId: string) => {
  const m = readAgent(agentId).model;
  return m && m !== "inherit" ? m : undefined;
};

/** A teammate saying something to you by name: it waits on you (meta.ask). Not its "checking…" lines or cards. */
const asksYou = (m: Omit<Message, "id" | "ts">) =>
  !!teammate(m.author) && (m.kind ?? "text") === "text" && !m.meta?.interim && mentions(m.text).includes("user");

// Messages from before asks were tracked: still open unless you've replied or reacted to it, or written something that
// went to its teammate since.
for (const c of channels.values()) {
  const all = messages.get(c.id) ?? [];
  let changed = false;
  all.forEach((m, i) => {
    if (m.meta?.ask || !asksYou(m)) return;
    const later = all.slice(i + 1);
    const handled =
      m.meta?.reactions?.some((r) => r.by === "user") ||
      later.some(
        (u) =>
          u.author === "user" &&
          !u.meta?.feedbackFor &&
          (!!c.dm || u.meta?.replyTo?.id === m.id || u.meta?.routedTo?.includes(m.author) || later.some((a) => a.author === m.author && a.meta?.answers === u.id)),
      );
    m.meta = { ...m.meta, ask: { open: !handled } };
    changed = true;
  });
  if (changed) saveMessages(c.id);
}

type Turn = { channelId: string; agentId: string; tools: ChatTools };
type ChatTools = { startJob(input: any): string; checkJobs(): string; readJob(jobId: string): string; messageJob(jobId: string, text: string, approved?: string[]): string; stopJob(jobId: string): string; requestTool(input: any): string };

/**
 * A teammate's chat turn while it runs. `seen` and `events`: what it was given to read, to give again if it's cut off.
 * `restart`: your new message sent it to the same teammate, so the turn is dropped and run again. `started`: the jobs it
 * started meanwhile, which the new turn is told about. `item`: its line in the "Heading out" list, and `cut`: it didn't
 * end in time for that.
 */
type Busy = { channelId: string; stop: () => void; activity?: string; seen?: number; events: string[]; answers?: string; restart?: boolean; started: string[]; item?: StoppedItem; cut?: boolean; done?: Promise<unknown> };

/**
 * What was working when an update restarted the app (Team.closeForRestart), for the next build to pick up
 * (Team.resumeAfterRestart): chat turns cut off mid-reply, channels waiting for a teammate, job reports not yet read,
 * and running jobs.
 */
type Resume = {
  at: number;
  turns: { channelId: string; agentId: string; seen?: number; events: string[]; answers?: string }[];
  queue: Record<string, string[]>;
  events: Record<string, string[]>;
  turnsLeft: Record<string, number>; // JSON writes Infinity (no pause) as null
  turnLimits?: Record<string, number>;
  jobs: { channelId: string; jobId: string }[];
};
const RESUME_FILE = join(DATA, "resume.json");
/** A resume file older than this is from a restart that went wrong long ago: its work stays stopped. */
const RESUME_WITHIN = 60 * 60_000;
const JOB_RESUME_PROMPT =
  "Harmonia restarted for an app update while you were working, and your run was cut off. Continue the job from where you stopped. Check what's already done (files, commands, anything you sent) before you redo any of it.";

/** In front of a brief that's sent again: Harmonia may have closed before it heard that the job had read it, and begun. */
const RESENT = "You may have started on this already: check what's done or sent before you redo it.";

const allowedPrompt = (rules: string[]) => `${USER_NAME} allowed ${rules.join(", ")}. Continue the job from where you stopped.`;

export class Team {
  private busy = new Map<string, Busy>(); // teammate id → its chat turn
  private queue = new Map<string, string[]>(); // teammate id → channels waiting for its chat session
  private again = new Set<string>(); // `${channelId}:${agentId}`: new messages came in while it answered there
  private events = new Map<string, string[]>(); // `${channelId}:${agentId}` → job reports etc. for the next turn
  private turnsLeft = new Map<string, number>();
  private turnLimits = new Map<string, number>(); // what each count started from, for the pause message
  private activity = new Map<string, string>(); // `${channelId}:${agentId}` → typing-bar status
  private turns = new Map<string, Turn>(); // per-turn token → the turn its job tools act for
  private jobRuns = new Map<string, Run>(); // `${channelId}:${jobId}`
  private stopping = new Set<string>();
  private causes = new Map<string, string>(); // `${channelId}:${agentId}` → the message that woke it, for answers.
  private tidied = new Map<string, string>(); // channel id → what its "Waiting on you" list looked like at the last tidy (ask-tidy.ts)
  private tidying = new Set<string>(); // channels being tidied now
  private splitting = new Set<string>(); // asks Mozart is splitting, or failed to split since the app started
  private closing = false; // an update is restarting the app: runs that end now leave no trace, and nobody is woken

  private out = readHeadingOut(); // "Heading out" (heading-out.ts): on or off, and what stopped
  private outJobs = new Map<Job, { item: StoppedItem; asked: string; read?: boolean; cut?: boolean }>(); // jobs asked to stop for it
  private goOn = new Set<Job>(); // you came back before these had stopped: they go on once they have
  private saveWithin = SAVE_WITHIN;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private closeWithin = 3000; // how long a job that has answered gets to save its session and exit, before it's stopped
  private unsaved = false; // the list isn't on disk (a full one, say): tried again every `retryWrite`
  private retryWrite = 5000;
  private retryTimer?: ReturnType<typeof setTimeout>;
  /**
   * What's between two steps, and so in no queue yet: a message Mozart is choosing someone for, and a reply's handoffs
   * until its last bubble is out. Each entry puts itself in the "Heading out" list. Once it's taken out of here, the step
   * it waited for does nothing.
   */
  private unsettled = new Set<() => void>();
  private typing = new Set<() => void>(); // replies with bubbles still to come: each entry posts the rest at once
  private landWithin = 10_000; // how long a resumed item stays on disk, in case Harmonia is killed before it got going
  private landTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private emit: Emit,
    private serverUrl: string,
  ) {}

  /** The message the teammate's turn in this channel answers, if it's in one there: `{ answers }` for a message's meta. */
  answering(channelId: string, agentId: string): { answers?: string } {
    const b = this.busy.get(agentId);
    return b?.channelId === channelId && b.answers ? { answers: b.answers } : {};
  }

  activityFor(channelId: string) {
    return [...this.activity].filter(([k]) => k.startsWith(channelId + ":")).map(([k, status]) => ({ agentId: k.split(":")[1], status }));
  }

  sessions(): SessionView[] {
    return ROSTER.map((t) => {
      const b = this.busy.get(t.id);
      const s = agentSessions[t.id] ?? { sessionId: "", createdAt: 0, turns: 0, cost: 0, cacheRead: 0, inputTotal: 0 };
      return { ...s, agentId: t.id, title: chatTitle(t.id), busyIn: b?.channelId, activity: b?.activity, queue: this.queue.get(t.id) ?? [] };
    });
  }

  private emitSessions() {
    this.emit({ type: "sessions", sessions: this.sessions() });
  }

  post(ch: Channel, m: Omit<Message, "id" | "ts">) {
    if (asksYou(m)) m = { ...m, meta: { ...m.meta, ask: { open: true } } };
    const msg = addMessage(ch.id, m);
    this.emit({ type: "message", channelId: ch.id, message: msg });
    return msg;
  }

  private emitJob(ch: Channel, job: Job) {
    this.emit({ type: "job", channelId: ch.id, job });
  }

  private setActivity(ch: Channel, agentId: string, status: string | null) {
    const key = `${ch.id}:${agentId}`;
    if (status) this.activity.set(key, status);
    else if (!this.activity.delete(key)) return;
    this.emit({ type: "activity", channelId: ch.id, agentId, status });
  }

  /**
   * Opens or closes what a teammate's message asks of you. False when the message asks nothing. `tidy`: the reason, when the
   * tidy (ask-tidy.ts) closes it; it goes out in this one update, so the page never sees a plain close first.
   */
  setAsk(ch: Channel, messageId: string, open: boolean, tidy?: string): boolean {
    const msg = messages.get(ch.id)?.find((m) => m.id === messageId);
    if (!msg?.meta?.ask) return false;
    if (msg.meta.ask.open === open) return true;
    const { questions } = msg.meta.ask;
    // A reopened ask is kept: the tidy leaves it alone.
    msg.meta.ask = open ? { open, kept: true, questions } : { open, closedAt: Date.now(), ...(tidy !== undefined && { why: tidy, tidied: true }), questions };
    saveMessages(ch.id);
    this.emit({ type: "update", channelId: ch.id, message: msg });
    return true;
  }

  /**
   * Has Mozart split an open ask into its questions, once (the panel asks for it when it shows the message). The result
   * is kept on the message; a failed call is tried again only after a restart, and the panel shows the single card.
   */
  async splitAsk(ch: Channel, messageId: string) {
    const all = messages.get(ch.id) ?? [];
    const i = all.findIndex((m) => m.id === messageId);
    const msg = all[i];
    const ask = msg?.meta?.ask;
    if (!ask?.open || ask.questions || this.splitting.has(messageId)) return;
    this.splitting.add(messageId);
    let questions: AskQuestion[] | undefined = [];
    if (mightAskSeveral(msg.text) && !setting("STUB")) {
      const before = all.slice(Math.max(0, i - 8), i).filter((m) => m.kind !== "status" && !m.meta?.interim).map((m) => line(m, ch.id));
      const answer = await quickAnswer(splitSystem(), splitPrompt(before, msg.text), MOZART_DIR, { agentId: "mozart", channelId: ch.id }, "mozart");
      questions = parseSplit(answer, [...before, msg.text].join("\n"));
      if (!questions) return; // stays in `splitting`: no retry until a restart
    }
    this.splitting.delete(messageId);
    if (!msg.meta?.ask) return;
    msg.meta.ask.questions = questions;
    saveMessages(ch.id);
    this.emit({ type: "update", channelId: ch.id, message: msg });
  }

  /**
   * Closes the open asks the conversation has settled (ask-tidy.ts), when the panel is opened. Skipped when the channel's
   * messages and open asks are as they were at the last tidy; a failed run leaves the list as it is and is tried again
   * next time. Only the ask is closed (it stays in "Recently cleared"): no message is changed or deleted.
   */
  async tidyAsks(ch: Channel, skip: string[] = [], ask: typeof quickAnswer = quickAnswer) {
    const all = messages.get(ch.id) ?? [];
    if (ch.status === "archived") return;
    // `skip`: asks with an answer being typed (the page knows). A split ask (several questions, or one not split yet) is left to you: settling one question doesn't settle it.
    const items = openAsks(all).filter((m) => !skip.includes(m.id) && !m.meta?.ask?.questions?.length && !(m.meta?.ask?.questions === undefined && mightAskSeveral(m.text)));
    const snap = snapshot(all, items, ch.jobs);
    if (!items.length || this.tidying.has(ch.id) || this.tidied.get(ch.id) === fingerprint(snap, openAsks(all).map((m) => m.id))) return;
    this.tidying.add(ch.id);
    try {
      const answer = await ask(tidySystem(), tidyPrompt(all, (m) => line(m, ch.id), items, ch.jobs), MOZART_DIR, { agentId: "mozart", channelId: ch.id }, "mozart");
      const now = messages.get(ch.id) ?? [];
      const gone = parseTidy(answer, now, new Set(items.map((m) => m.id)), ch.jobs);
      if (!gone) return;
      for (const { id, why } of gone) {
        const m = now.find((x) => x.id === id);
        if (m) this.setAsk(ch, id, false, why); // `tidied`: the page puts it back if you've started answering
      }
      // What was seen before the run: a message that came meanwhile makes the next opening check again. With asks skipped
      // the check wasn't complete, so it isn't remembered.
      if (!skip.length) this.tidied.set(ch.id, fingerprint(snap, openAsks(messages.get(ch.id) ?? []).map((m) => m.id)));
    } finally {
      this.tidying.delete(ch.id);
    }
  }

  /** Your plain answer (no reply picked) went to the teammate that asked last: its latest open question is answered. */
  private closeLatestAsk(ch: Channel, agentId: string, answer: Message) {
    const all = messages.get(ch.id) ?? [];
    const asked = all.slice(0, all.indexOf(answer)).findLast((m) => m.author === agentId && m.meta?.ask?.open);
    if (asked) this.setAsk(ch, asked.id, false);
  }

  /** Tags a channel (or clears its tag). Archiving is refused while a teammate or job is still working there. */
  setStatus(ch: Channel, status: ChannelStatus | undefined): string | undefined {
    if (ch.dm && status) return `Your DM with ${nameOf(ch.dm)} has no status: it's always there.`;
    if (status === "archived" && ch.status !== "archived") {
      const chatting = [...this.busy].filter(([, b]) => b.channelId === ch.id).map(([id]) => nameOf(id));
      const jobs = ch.jobs.filter((j) => j.status === "running").map((j) => `${nameOf(j.agentId)}'s job ${j.id}`);
      const working = [...chatting, ...jobs];
      if (working.length) return `${working.join(", ")} ${working.length > 1 ? "are" : "is"} still working in #${ch.name}. Stop ${working.length > 1 ? "them" : "it"} or wait, then archive.`;
      for (const [agentId, q] of this.queue) {
        if (q.includes(ch.id)) q.splice(q.indexOf(ch.id), 1);
        this.setActivity(ch, agentId, null);
      }
      for (const key of [...this.events.keys()]) if (key.startsWith(ch.id + ":")) this.events.delete(key);
      ch.waitingOn = undefined;
    }
    if (status) Object.assign(ch, { status, statusAt: Date.now() });
    else {
      delete ch.status;
      delete ch.statusAt;
    }
    saveChannels();
    this.emit({ type: "channel", channel: ch });
    this.emitSessions();
  }

  /** Tags a channel with a ClickUp task ("ABC-123", "123" with a task prefix set, or a task URL), or clears it with "". */
  setTask(ch: Channel, input: string): string | undefined {
    const text = input.trim();
    if (!text) delete ch.task;
    else {
      const task = parseTask(text);
      if (!task) return `Type a task id like ${CLICKUP_TASK_PREFIX || "ABC"}-123, or paste the task's ClickUp link.`;
      ch.task = task;
    }
    saveChannels();
    this.emit({ type: "channel", channel: ch });
  }

  // ---------- From the user ----------

  private coordinating = new Map<string, Promise<unknown>>(); // channel id → its Mozart decisions, one at a time

  /**
   * A message from you: typed here, or in a linked Slack conversation (`via: "slack"`, and where it is there), maybe
   * with files (attachments.ts), or posted for you by a sender through /mcp (`sender`, mcp.ts). An @mention, "Name, …" or a reply to a teammate's message goes to that teammate;
   * anything else, the channel's Mozart decides. Either way Mozart may make it a reaction instead of a turn. In a DM,
   * it goes to the DM's teammate, whoever it names: nobody else is there.
   */
  userMessage(ch: Channel, text: string, replyToId?: string, from: { via?: "slack"; slack?: SlackRef; files?: Attachment[]; voice?: Voice; sender?: { id: string; name: string } } = {}): Message {
    const target = replyToId ? messages.get(ch.id)?.find((m) => m.id === replyToId) : undefined;
    const replyTo = target && { id: target.id, author: target.author, text: replyText(target).slice(0, 300) };
    const meta = {
      ...(replyTo && { replyTo }),
      ...(from.files?.length && { files: from.files }),
      ...(from.voice && { voice: from.voice }),
      ...(from.sender && { sender: from.sender }),
      ...(from.via && { via: from.via }),
      ...(from.slack && { slack: from.slack }),
    };
    const msg = this.post(ch, { author: "user", text, ...(Object.keys(meta).length && { meta }) });
    // Read before your reply closes the question it answers.
    const asking = new Set(openAsks(messages.get(ch.id) ?? []).map((m) => m.author));
    if (target) this.setAsk(ch, target.id, false);
    const named = mentions(text).filter((id) => id !== "user");
    // A reply to a teammate's message goes to that teammate (no Mozart), unless the reply names someone.
    const atStart = addressedAtStart(text) ?? (target && teammate(target.author) ? target.author : undefined);
    const waitingOn = ch.waitingOn;
    // An app posting for you (senders.ts) doesn't answer what a teammate asked you: it stays on your "Waiting on you".
    if (!msg.meta?.sender) ch.waitingOn = undefined;
    saveChannels();
    this.startCount(ch);
    this.closePauses(ch);
    if (ch.dm) {
      if (!target && !msg.meta?.sender && waitingOn === ch.dm) this.closeLatestAsk(ch, ch.dm, msg);
      if (ch.status !== "archived" && teammate(ch.dm)) this.wake(ch, ch.dm, msg);
      return msg;
    }
    let addressed = named.length ? named : atStart ? [atStart] : undefined;
    // "Yes, @Sherlock review meanwhile": the tag doesn't take the answer away from the teammate you're answering (the one
    // waited on, or the one whose message you replied to). They answer too, in the same one Mozart call. An old @mention
    // of you doesn't count: you may have answered it since.
    if (named.length && addressed) {
      const also = [teammate(waitingOn ?? "") ? waitingOn : undefined, target && teammate(target.author) ? target.author : undefined];
      addressed = [...addressed, ...also.filter((id, i): id is string => !!id && !addressed!.includes(id) && also.indexOf(id) === i)];
    }
    // Whose question this answers: the teammates it's for that have one open, or else the one waiting on you.
    const asked = msg.meta?.sender ? [] : addressed ? addressed.filter((id) => id === waitingOn || asking.has(id)) : waitingOn && teammate(waitingOn) ? [waitingOn] : [];
    this.coordinate(ch, msg, waitingOn, addressed, asked);
    return msg;
  }

  /**
   * Someone else's message in a linked Slack conversation. It's context for the teammates and Mozart (they read it
   * with the rest of the channel), but it never wakes anyone: the teammates work for you.
   */
  guestMessage(ch: Channel, name: string, text: string, slackId?: string, slack?: SlackRef, files?: Attachment[], voice?: Voice) {
    const guest = { name: name.slice(0, 80) || "Someone", ...(slackId && { slackId }) };
    return this.post(ch, { author: "guest", text, meta: { guest, ...(files?.length && { files }), ...(voice && { voice }), via: "slack", ...(slack && { slack }) } });
  }

  /**
   * The channel's Mozart decides who answers `msg` and who just reacts to it, after any decision still running there.
   * `addressed`: the teammates your message names, who answer it unless a reaction is enough. Nothing shows meanwhile.
   * `note`: what whoever answers is told first.
   */
  private coordinate(ch: Channel, msg: Message, waitingOn?: string, addressed?: string[], asked?: string[], note?: string) {
    const prev = this.coordinating.get(ch.id) ?? Promise.resolve();
    const park = () => this.parkMessage(ch, msg, { waitingOn, addressed, asked });
    this.unsettled.add(park);
    const next = prev.then(async () => {
      if (ch.status === "archived" || !this.unsettled.has(park)) return;
      const d = await decide({ ch, all: messages.get(ch.id) ?? [], msg, line: (m) => line(m), waitingOn, addressed, asked }).catch((e) => ({
        to: addressed ?? (msg.author === "user" ? [waitingOn ?? TRIAGE] : []),
        react: [],
        why: `Mozart failed: ${String(e).slice(0, 80)}`,
        by: "rule" as const,
      }));
      if (!this.unsettled.delete(park)) return; // you headed out meanwhile: it's in the list, and Mozart is asked again
      for (const r of d.react) this.react(ch, msg.id, r.by, r.emoji);
      const heard = new Set([...d.to, ...d.react.map((r) => r.by)]);
      if (msg.author === "user" && !msg.meta?.sender && !msg.meta?.replyTo && waitingOn && heard.has(waitingOn) && (heard.size === 1 || addressed?.includes(waitingOn))) this.closeLatestAsk(ch, waitingOn, msg);
      // A message for a teammate by name that it answers, and a teammate's message nobody needs to answer, keep no note:
      // that's the usual case.
      // A message that names its teammates keeps only who it went to: a file sent right after it goes to them too (`filesRoute`).
      if (addressed && msg.author === "user" && !d.react.length) {
        msg.meta = { ...msg.meta, routedTo: d.to };
        saveMessages(ch.id);
        this.emit({ type: "update", channelId: ch.id, message: msg });
      } else if (d.react.length || (!addressed && (msg.author === "user" || d.to.length))) {
        msg.meta = { ...msg.meta, routedTo: d.to, routeWhy: d.by === "mozart" ? `Mozart: ${d.why}` : d.why, routeBy: d.by };
        if (d.react.length) msg.meta.routeReact = d.react.map((r) => r.by);
        saveMessages(ch.id);
        this.emit({ type: "update", channelId: ch.id, message: msg });
      }
      for (const id of d.to) {
        // Your new message for a teammate still answering you here: it drops that answer and reads both messages in one turn.
        if (msg.author === "user" && !msg.meta?.sender) this.interrupt(ch, id);
        if (note) this.queueEvent(ch, id, note);
        this.wake(ch, id, msg);
      }
    }).catch((e) => console.error(`Routing a message in ${ch.id} failed:`, e)).finally(() => this.unsettled.delete(park));
    this.coordinating.set(ch.id, next);
    next.finally(() => this.coordinating.get(ch.id) === next && this.coordinating.delete(ch.id));
  }

  decide(ch: Channel, messageId: string, decision: "once" | "always" | "denied") {
    const msg = messages.get(ch.id)?.find((m) => m.id === messageId);
    const p = msg?.meta?.permission;
    if (!msg || !p || p.status !== "pending") return;
    // The job's other cards for the same rule are answered too: one left waiting would hold the job back.
    const same = messages.get(ch.id)!.filter((m) => {
      const q = m.meta?.permission;
      return m === msg || (!!p.jobId && q?.jobId === p.jobId && q.rule === p.rule && q.status === "pending");
    });
    for (const m of same) m.meta!.permission!.status = decision;
    saveMessages(ch.id);
    for (const m of same) this.emit({ type: "update", channelId: ch.id, message: m });
    if (decision === "always" && !ch.allowedTools.includes(p.rule)) ch.allowedTools.push(p.rule);
    saveChannels();
    const listed = this.out.items.find((i) => i.jobId === p.jobId && i.channelId === ch.id && i.needs);
    if (listed) {
      listed.needs = this.pendingRules(ch, listed.jobId!);
      this.saveOut();
    }

    const job = p.jobId ? ch.jobs.find((j) => j.id === p.jobId) : undefined;
    if (job) {
      // Already running (another of its cards was allowed first): a second run on the session would mix the two up.
      const live = this.runningOnSession(ch, job);
      if (decision === "denied") {
        const run = live ?? job;
        run.denied = [...(run.denied ?? []), ...same.map((m) => m.meta!.permission!).map(({ rule, summary }) => ({ rule, summary }))]; // until its run, or its next one, ends
        saveChannels();
      }
      if (live) {
        if (decision === "denied") {
          this.queueEvent(ch, job.agentId, `${USER_NAME} denied ${p.rule}. Job ${live.id} "${live.title}" is still running, without it.`);
          return this.wake(ch, job.agentId);
        }
        if (decision === "once") live.allowed.push(p.rule);
        live.allowedMeanwhile = [...(live.allowedMeanwhile ?? []), p.rule]; // runJob goes on with it when this run ends
        return saveChannels();
      }
      if (decision === "denied") {
        // It paused for "Heading out" with this card open, or you allowed another of its cards since: it goes on anyway.
        if (this.out.items.some((i) => i.jobId === job.id && i.channelId === ch.id && !i.resumed && goesOn(i))) {
          this.queueEvent(ch, job.agentId, `${USER_NAME} denied ${p.rule}. Job ${job.id} "${job.title}" goes on without it once ${USER_NAME} is back.`);
          return this.wake(ch, job.agentId);
        }
        // Only a job that waits on its cards stops: one that has ended keeps how it ended.
        if (job.status !== "blocked") {
          this.queueEvent(ch, job.agentId, `${USER_NAME} denied ${p.rule}. Job ${job.id} "${job.title}" had already ended, so that changes nothing for it.`);
          return this.wake(ch, job.agentId);
        }
        // Another of its cards still waits: allowing that one runs the job again, so it isn't over.
        const waits = messages.get(ch.id)!.map((m) => m.meta?.permission).filter((q) => q?.jobId === job.id && q.status === "pending");
        if (waits.length) {
          this.queueEvent(ch, job.agentId, `${USER_NAME} denied ${p.rule}. Job ${job.id} "${job.title}" still waits for an answer on ${waits.map((q) => q!.rule).join(", ")}.`);
          return this.wake(ch, job.agentId);
        }
        job.status = "stopped";
        job.endedAt = Date.now();
        this.emitJob(ch, job);
        this.queueEvent(ch, job.agentId, `${USER_NAME} denied ${p.rule}, so job ${job.id} "${job.title}" stopped.`);
        this.settle(this.jobItem(ch, job), "done", `You denied ${p.rule}, so it stopped.`);
        return this.wake(ch, job.agentId);
      }
      if (decision === "once") job.allowed.push(p.rule);
      if (this.out.on) this.post(ch, { author: "system", text: `Noted. Job ${job.id} goes on with ${p.rule} once "Heading out" is off.` });
      return this.runJob(ch, job, allowedPrompt([p.rule]), true, undefined, [], [p.rule]);
    }
    if (decision === "denied") return;
    this.startCount(ch);
    this.wake(ch, p.agentId);
  }

  /** Approve or deny a teammate's request for tools. Approved tools go into its agent file: its chat and its jobs. */
  decideTools(ch: Channel, messageId: string, decision: "approved" | "denied"): string | undefined {
    const msg = messages.get(ch.id)?.find((m) => m.id === messageId);
    const r = msg?.meta?.toolRequest;
    if (!msg || !r) return "That request is gone.";
    if (r.status !== "pending") return "Already decided.";
    if (decision === "approved") {
      try {
        addTools(r.agentId, r.tools.flatMap((t) => t.grants));
      } catch (err) {
        return `Couldn't update ${nameOf(r.agentId)}'s tools: ${String(err)}`;
      }
    }
    r.status = decision;
    saveMessages(ch.id);
    this.emit({ type: "update", channelId: ch.id, message: msg });
    const names = r.tools.map((t) => t.name).join(", ");
    this.queueEvent(
      ch,
      r.agentId,
      decision === "approved"
        ? `${USER_NAME} approved ${names}. You have ${r.tools.length > 1 ? "them" : "it"} now, here and in your jobs. Carry on with what you needed ${r.tools.length > 1 ? "them" : "it"} for.`
        : `${USER_NAME} denied ${names}. Do without ${r.tools.length > 1 ? "them" : "it"}, or ask what they'd prefer.`,
    );
    this.startCount(ch);
    if (this.out.on) {
      this.park(ch, r.agentId); // it can use them once you're back
      this.saveOut();
    } else this.wake(ch, r.agentId);
  }

  /** "Try again" on an error message: rerun that teammate on everything since its last good reply. */
  retry(ch: Channel, messageId: string): string | undefined {
    if (this.out.on) return OUT_REFUSED;
    const all = messages.get(ch.id) ?? [];
    const i = all.findIndex((m) => m.id === messageId);
    const err = all[i];
    if (!err || err.kind !== "error" || !teammate(err.author) || err.meta?.retried) return;
    err.meta = { ...err.meta, retried: true };
    saveMessages(ch.id);
    this.emit({ type: "update", channelId: ch.id, message: err });
    const agentId = err.author;
    let j = i - 1;
    while (j >= 0 && !(all[j].author === agentId && all[j].kind !== "error")) j--;
    if (j >= 0 && ch.lastSeen[agentId] !== undefined) ch.lastSeen[agentId] = Math.min(ch.lastSeen[agentId], j + 1);
    saveChannels();
    this.startCount(ch);
    this.wake(ch, agentId);
  }

  stop(ch: Channel, agentId: string) {
    const b = this.busy.get(agentId);
    if (b?.channelId === ch.id) return b.stop();
    const q = this.queue.get(agentId);
    if (q?.includes(ch.id)) {
      q.splice(q.indexOf(ch.id), 1);
      this.setActivity(ch, agentId, null);
      this.emitSessions();
    }
  }

  /** Forget the session and what the teammate has read in every channel (it re-reads them as "new" next time). */
  private dropSession(agentId: string) {
    delete agentSessions[agentId];
    for (const c of channels.values()) delete c.lastSeen[agentId];
  }

  /** Forget the teammate's chat session: its next turn starts a new one and re-reads each channel. Jobs are untouched. */
  resetSession(agentId: string): string | undefined {
    if (this.busy.has(agentId)) return `${nameOf(agentId)} is in the middle of a reply. Try again when it's done.`;
    this.dropSession(agentId);
    saveAgentSessions();
    saveChannels();
    this.emitSessions();
  }

  // ---------- Restarting for an update ----------

  /**
   * An update is about to restart the app. Writes down what's working (resume.json, right away: the process exits
   * next) and stops it, so the next build picks it all up (resumeAfterRestart). Without the stop, a teammate's Claude
   * Code could outlive the server and still be writing to the session the next build resumes.
   */
  closeForRestart() {
    if (this.out.on) return this.closeHeadingOut();
    const r: Resume = {
      at: Date.now(),
      turns: [...this.busy].map(([agentId, b]) => ({ channelId: b.channelId, agentId, seen: b.seen, events: b.events, answers: b.answers })),
      queue: Object.fromEntries([...this.queue].filter(([, q]) => q.length)),
      events: Object.fromEntries(this.events),
      turnsLeft: Object.fromEntries(this.turnsLeft),
      turnLimits: Object.fromEntries(this.turnLimits),
      jobs: [...channels.values()].flatMap((c) => c.jobs.filter((j) => j.status === "running").map((j) => ({ channelId: c.id, jobId: j.id }))),
    };
    writeFileSync(RESUME_FILE, JSON.stringify(r, null, 1));
    this.landed(() => true); // resume.json has them now
    this.closing = true;
    for (const b of this.busy.values()) b.stop();
    for (const run of this.jobRuns.values()) run.stop();
  }

  /**
   * The app is quitting. While "Heading out" is on, or what it stopped has only just been resumed, what's still running is
   * stopped first, and gets a moment to exit: a run that outlived the server could still be writing to its session when
   * "Resume everything" continues it.
   */
  quit(): Promise<void> {
    if (!this.out.on && !this.out.going?.length) return Promise.resolve();
    return (this.quitting ??= this.stopForQuit()); // two signals are still one quit
  }
  private quitting?: Promise<void>;

  private async stopForQuit() {
    // An update's restart may have closed everything already.
    if (!this.closing && this.out.on) this.closeForRestart();
    else if (!this.closing) {
      this.closing = true; // they're still on disk, and in the list at the next start
      for (const run of [...this.busy.values(), ...this.jobRuns.values()]) run.stop();
    }
    const runs = [...[...this.busy.values()].map((b) => b.done), ...[...this.jobRuns.values()].map((run) => run.done)];
    await Promise.race([Promise.allSettled(runs), Bun.sleep(2000)]); // the Mac app waits 3 seconds for the server
  }

  /** On start: picks up what an update's restart cut off (closeForRestart). */
  resumeAfterRestart() {
    // Heading out is still on: nothing resumes until you say so, whatever restarted the app.
    if (this.out.on) {
      rmSync(RESUME_FILE, { force: true });
      // A server that was killed doesn't take its runs with it. One that can't be stopped holds up its own session only (runAgent).
      const sessions = this.out.items.map((i) => (i.kind === "job" ? channels.get(i.channelId)?.jobs.find((j) => j.id === i.jobId)?.sessionId : agentSessions[i.agentId]?.sessionId));
      void endLeftovers(sessions.filter((id) => id !== undefined)).catch((e) => console.error("Looking for runs left behind failed:", e));
      for (const item of this.out.items) {
        const ch = channels.get(item.channelId);
        // Its teammate had been woken for it, and never answered.
        if (item.again && ch && item.agentId && !(item.kind === "job" && goesOn(item)) && isOpen(item)) this.unread(ch, item.agentId, item.seen);
        delete item.again;
      }
      this.cutSaving("closed");
      // The app died between sending the list and clearing it: the message is there, so it was sent. What came in after it is added.
      const dm = [...channels.values()].find((c) => c.dm && messages.get(c.id)?.some((m) => m.meta?.headingOut !== undefined && m.meta.headingOut === this.out.since));
      if (dm) this.sendStopped(dm);
      return;
    }
    if (!existsSync(RESUME_FILE)) return;
    let r: Resume;
    try {
      r = JSON.parse(readFileSync(RESUME_FILE, "utf8"));
    } catch {
      r = { at: 0 } as Resume;
    }
    rmSync(RESUME_FILE, { force: true });
    if (Date.now() - r.at > RESUME_WITHIN) return;

    const picked = new Map<string, string[]>(); // channel id → what's picked up there, for its note
    const note = (channelId: string, what: string) => picked.set(channelId, [...(picked.get(channelId) ?? []), what]);
    for (const [id, n] of Object.entries(r.turnsLeft ?? {})) this.turnsLeft.set(id, n ?? Infinity);
    for (const [id, n] of Object.entries(r.turnLimits ?? {})) this.turnLimits.set(id, n ?? Infinity);
    for (const [key, lines] of Object.entries(r.events ?? {})) this.events.set(key, lines);
    const jobs = (r.jobs ?? []).flatMap((ref) => {
      const ch = channels.get(ref.channelId);
      const job = ch?.jobs.find((j) => j.id === ref.jobId);
      return ch && job && job.status !== "running" ? [{ ch, job }] : [];
    });
    // A reply cut off mid-way: the teammate reads the same messages again, and is told why.
    for (const t of r.turns ?? []) {
      const ch = channels.get(t.channelId);
      if (!ch || !teammate(t.agentId)) continue;
      if (t.seen === undefined) delete ch.lastSeen[t.agentId];
      else ch.lastSeen[t.agentId] = t.seen;
      const key = `${ch.id}:${t.agentId}`;
      const going = jobs.filter((j) => j.ch === ch && j.job.agentId === t.agentId).map((j) => `${j.job.id} "${j.job.title}"`);
      const cut =
        `[${time(Date.now())}] (event) Harmonia restarted for an app update while you were answering here, so that reply never went out. Anything you did with tools before the restart did happen.` +
        (going.length ? ` Your job${going.length > 1 ? "s" : ""} ${going.join(", ")} carr${going.length > 1 ? "y" : "ies"} on: don't start ${going.length > 1 ? "them" : "it"} again.` : "");
      this.events.set(key, [...t.events, ...(this.events.get(key) ?? []), cut]);
      this.turnsLeft.set(ch.id, Math.max(this.turnsLeft.get(ch.id) ?? 0, 1) + 1);
      note(ch.id, `${nameOf(t.agentId)}'s reply`);
    }
    for (const { ch, job } of jobs) {
      note(ch.id, `${nameOf(job.agentId)}'s job ${job.id}`);
      this.pickUpJob(ch, job, JOB_RESUME_PROMPT);
    }
    saveChannels();
    for (const [channelId, what] of picked) {
      const ch = channels.get(channelId)!;
      // App only (via "slack" keeps it out of the linked Slack conversation): a restart is nobody's business there.
      this.post(ch, { author: "system", text: `Harmonia restarted for an update. Picking up where it stopped: ${what.join(", ")}.`, meta: { via: "slack" } });
    }
    // Interrupted turns first, then the channels that were waiting for a teammate, then unread job reports.
    for (const t of r.turns ?? []) {
      const ch = channels.get(t.channelId);
      if (ch) this.wake(ch, t.agentId, t.answers ? messages.get(ch.id)?.find((m) => m.id === t.answers) : undefined);
    }
    for (const [agentId, ids] of Object.entries(r.queue ?? {})) {
      for (const id of ids) {
        const ch = channels.get(id);
        if (ch && teammate(agentId)) this.wake(ch, agentId);
      }
    }
    for (const key of Object.keys(r.events ?? {})) {
      const [channelId, agentId] = key.split(":");
      const ch = channels.get(channelId);
      if (ch && teammate(agentId)) this.wake(ch, agentId);
    }
  }

  /**
   * Runs a job again on its session, after it was cut off or stopped to be continued. One stopped before it had read what
   * it was told (it was waiting for an old run to end, say) is told that instead: its session knows nothing of it.
   */
  private pickUpJob(ch: Channel, job: Job, note: string, allow: string[] = []) {
    const allowed = allow.length ? allowedPrompt(allow) : "";
    const prompt = job.unreadPrompt ? [job.unreadPrompt, allowed].filter(Boolean).join("\n\n") : [note, allowed].filter(Boolean).join(" ");
    // What its chat side sent it: the messages it hadn't read, or all of them if it starts over from its brief.
    const sent = job.messages ?? [];
    const withMessages = (text: string, list: JobMessage[]) => [text, ...list.map((m) => composeJobMessage(job.agentId, m))].join("\n\n");
    const unread = sent.filter((m) => !m.read);
    const again = withMessages(prompt, unread);
    this.runJob(ch, job, job.unreadPrompt ? `${RESENT}\n\n${again}` : again, true, `${RESENT}\n\n${withMessages(this.startOver(job), sent)}`, unread);
    job.unreadPrompt = prompt; // that line and the messages are kept apart, and added again
  }

  /** What a job starts over with: all it was first told, with the chat's context, if it never read that. Else its brief. */
  private startOver = (job: Job) => (job.unreadPrompt?.includes(job.brief) ? job.unreadPrompt : job.brief);

  // ---------- Heading out (heading-out.ts) ----------

  headingOut = () => headingOutView(this.out, this.unsaved);

  /**
   * Every write of the list goes through here, so one that fails shows in the bar and is tried again. What it speaks of
   * (a reply, a report) goes to disk with it: the bar turns green on this, and then the Mac may go down at once.
   */
  private writeOut() {
    clearTimeout(this.retryTimer);
    const saved = saveNow();
    this.unsaved = !writeHeadingOut(this.out) || !saved;
    if (this.unsaved) this.retryTimer = setTimeout(() => this.safely(() => this.saveOut()), this.retryWrite);
  }

  private saveOut() {
    this.tellClosed();
    this.writeOut();
    // Only once the list is on disk: this says so.
    if (this.tellAllClosed()) this.writeOut();
    this.emit({ type: "headingOut", headingOut: this.headingOut() });
  }

  /**
   * What "Heading out" says in the chats, so you see it there and in Slack: Harmonia writes it itself, and nobody is
   * woken. As status updates, they aren't read by the teammates, count as nobody's turn and ask nothing of you.
   */
  private tell(ch: Channel, author: string, step: "closing" | "closed" | "all", text: string) {
    const since = this.out.since!;
    // In the chat already: Harmonia was killed after this was saved, and before the list was.
    if (messages.get(ch.id)?.some((m) => m.author === author && m.meta?.outNote?.since === since && m.meta.outNote.step === step)) return;
    this.post(ch, { author, kind: "status", text, meta: { outNote: { since, step } } });
  }

  /** The jobs that were asked to stop, by chat and teammate: each of these gets one message. */
  private toldJobs() {
    return Object.values(Object.groupBy(this.out.items.filter((i) => i.told), (i) => `${i.channelId}:${i.agentId}`)) as StoppedItem[][];
  }

  /** Still stopping: also one that was cut off, until its run is gone. */
  private stillClosing = (i: StoppedItem) => i.state === "saving" || (!!i.told && this.jobRuns.has(`${i.channelId}:${i.jobId}`));

  /**
   * A teammate whose jobs in a chat have all stopped says so there. Not while the app itself is closing: Slack wouldn't
   * get it any more, so the next start does it. `now`: the list is being sent, so there's no later.
   */
  private tellClosed(now = false) {
    if (!this.out.on || this.closing) return;
    for (const jobs of this.toldJobs()) {
      const ch = channels.get(jobs[0].channelId);
      if (ch && (now || !jobs.some(this.stillClosing))) this.tell(ch, jobs[0].agentId, "closed", closedText(jobs));
    }
  }

  /** The last word, in the chat where you pressed the button. False when it isn't time for it, or it's been said. */
  private tellAllClosed(): boolean {
    if (!this.out.on || !this.out.tell || this.closing || this.unsaved || this.out.items.some(this.stillClosing)) return false;
    const ch = channels.get(this.out.tell);
    delete this.out.tell;
    if (ch) this.tell(ch, "system", "all", allClosedText(this.out.items));
    return true;
  }

  private addItem(ch: Channel, agentId: string, item: Omit<StoppedItem, "id" | "channelId" | "chat" | "agentId">): StoppedItem {
    const full = { id: crypto.randomUUID(), channelId: ch.id, chat: ch.dm ? `DM with ${nameOf(ch.dm)}` : `#${ch.name}`, agentId, ...item };
    this.out.items.push(full);
    return full;
  }

  /** Resumed items that have got going, or ended: they need no second chance after a crash. */
  private landed(which: (i: StoppedItem) => boolean) {
    const left = this.out.going?.filter((i) => !which(i));
    if (!left || left.length === this.out.going!.length) return;
    this.out.going = left.length ? left : undefined;
    this.writeOut();
  }

  /** The rules a job's open cards ask for. */
  private pendingRules(ch: Channel, jobId: string) {
    const open = (messages.get(ch.id) ?? []).map((m) => m.meta?.permission).filter((q) => q?.jobId === jobId && q.status === "pending");
    return [...new Set(open.map((q) => q!.rule))];
  }

  private jobItem(ch: Channel, job: Job) {
    return this.out.on ? this.out.items.find((i) => i.jobId === job.id && i.channelId === ch.id && !i.resumed) : undefined;
  }

  /** What an item says now, on disk at once: if the Mac dies halfway, what's in is kept. Nothing once you're back. */
  private settle(item: StoppedItem | undefined, state: StoppedItem["state"], where?: string) {
    if (!item || !this.out.on || !this.out.items.includes(item)) return;
    item.state = state;
    if (where?.trim()) item.where = clip(where.trim(), 4000);
    if (!this.saving().length) clearTimeout(this.saveTimer);
    this.saveOut();
  }

  private saving = () => this.out.items.filter((i) => i.state === "saving");

  /**
   * You're heading out: running jobs are asked to stop at a safe point and report, replies get to finish, and what waits
   * for a teammate waits on. After `saveWithin` the rest is stopped where it is. Pressed again, it changes nothing.
   * `pressedIn`: the chat you had open, which hears when everything is closed.
   */
  headOut(pressedIn?: string) {
    if (this.out.on) return;
    clearTimeout(this.saveTimer);
    clearTimeout(this.landTimer); // what was just resumed is at work, so it's listed again below
    for (const postRest of [...this.typing]) postRest();
    this.out = { on: true, since: Date.now(), items: [], sendTo: this.out.sendTo };
    for (const [agentId, b] of this.busy) {
      const ch = channels.get(b.channelId);
      if (!ch) continue;
      const asked = b.answers && messages.get(ch.id)?.find((m) => m.id === b.answers);
      // Cut off a moment ago (you sent the list), and not gone yet: it won't answer any more, and its notes are back in the queue.
      const events = b.cut ? this.takeEvents(ch, agentId) : b.events;
      b.item = this.addItem(ch, agentId, { kind: "reply", what: "A reply", where: asked ? `Answering: ${clip(asked.text, 300)}` : "Going over what's new in the chat.", state: b.cut ? "cut" : "saving", seen: b.seen, answers: b.answers, events });
    }
    this.parkUnsettled();
    this.parkWaiting();
    for (const ch of channels.values()) {
      for (const job of ch.jobs) {
        const what = `Job ${job.id}: ${job.title}`;
        if (job.status === "blocked") {
          const needs = this.pendingRules(ch, job.id);
          if (needs.length && ch.status !== "archived") this.addItem(ch, job.agentId, { kind: "job", jobId: job.id, what, where: clip(job.report ?? "", 2000), state: "card", needs });
        }
        const run = this.jobRuns.get(`${ch.id}:${job.id}`);
        if (!run) continue;
        // Asked to stop before (you were back for a moment), and still at it: it's the same stop, so it isn't asked again.
        const prev = this.outJobs.get(job);
        const over = this.isOver(job);
        const item = this.addItem(ch, job.agentId, { kind: "job", jobId: job.id, what, where: this.lastStep(job), said: job.lastText ?? "", state: prev?.cut && !over ? "cut" : "saving", ...(prev?.cut && { why: prev.item.why }), ...(over && { over, left: this.leftOpen(job) }), ...(prev?.item.allow && { allow: prev.item.allow }), ...(ch.status !== "archived" && { told: true }) });
        this.goOn.delete(job);
        this.outJobs.set(job, { ...(prev ?? { asked: crypto.randomUUID() }), item });
        if (this.answered.has(job)) this.closeAnswered(ch, job);
        else if (!prev) run.send(this.outJobs.get(job)!.asked, SAVE_PROMPT); // not taken: it's back at work after its answer, and stops at the next one
      }
    }
    for (const jobs of this.toldJobs()) this.tell(channels.get(jobs[0].channelId)!, jobs[0].agentId, "closing", closingText(jobs));
    // Nothing to wait for: the bar is green at once, and there's nothing to say. With no chat open, the first one that had something going.
    const going = this.out.items.filter(this.stillClosing).map((i) => i.channelId);
    if (going.length) this.out.tell = [pressedIn, ...going].find((id) => id && channels.has(id) && channels.get(id)!.status !== "archived");
    if (this.saving().length) this.saveTimer = setTimeout(() => this.safely(() => this.cutSaving("time")), this.saveWithin);
    this.saveOut();
    this.emitSessions();
  }

  /** The job has answered: only something it left running keeps it open. Asked to stop before that, its own word says whether it's done. */
  private isOver(job: Job) {
    const answer = this.answered.get(job);
    return !!answer && (!this.outJobs.get(job)?.read || savedReport(job.lastText ?? "").finished);
  }

  /** What it had left running, when only that says whether it's finished. */
  private leftOpen(job: Job) {
    const answer = this.answered.get(job);
    return answer?.leftRunning.length && !this.outJobs.get(job)?.read ? answer.leftRunning : undefined;
  }

  /** You say whether a job that may not be finished goes on with the rest. False when it's not in the list. */
  carryOn(id: string, on: boolean): boolean {
    const item = this.out.on && this.out.items.find((i) => i.id === id && !i.resumed && unsure(i));
    if (!item) return false;
    item.carryOn = on || undefined;
    this.saveOut();
    return true;
  }

  /** For the job's own teammate, before its report. */
  private leftNote = (left?: string[]) => (left?.length ? ` It was stopped with this still running: ${left.join(", ")}. So it may not be finished: continue it (continue_job) only if ${USER_NAME} asks.` : "");

  /** Stops a job that has answered, and so only waits on what it left running. Not right after its answer: it's still saving its session. */
  private closeAnswered(ch: Channel, job: Job) {
    const answer = this.answered.get(job)!;
    const run = this.jobRuns.get(`${ch.id}:${job.id}`);
    const stop = () => void (this.answered.get(job) === answer && run?.stop());
    const wait = answer.at + this.closeWithin - Date.now();
    if (wait > 0) setTimeout(() => this.safely(stop), wait);
    else stop();
  }

  /** The newest thing the job said or did. What it said in an earlier run isn't that. */
  private lastStep(job: Job) {
    const step = this.jobLogs.get(job)?.findLast((s) => !/^(?:result|error): /.test(s));
    if (step?.startsWith("said: ") && job.lastText?.trim()) return job.lastText.trim();
    // Its tool calls, and its subagents', are its activity too.
    if (job.activity && job.activity !== "starting") return `Last seen: ${job.activity}`;
    return step ?? (job.lastText?.trim() ? `${JUST_STARTED} Before that: ${job.lastText.trim()}` : JUST_STARTED);
  }

  /** Kept as it goes while it's closing, should the Mac die before the report. */
  private keepStep(job: Job) {
    const out = this.outJobs.get(job);
    if (!out || out.cut) return;
    out.item.said = job.lastText ?? "";
    this.settle(out.item, "saving", this.lastStep(job));
  }

  private parkUnsettled() {
    const parks = [...this.unsettled];
    this.unsettled.clear();
    for (const park of parks) park();
  }

  /** A message nobody has been picked for: Mozart gets it when you're back. */
  private parkMessage(ch: Channel, msg: Message, route: Route) {
    const what = teammate(msg.author) ? "A reply nobody had followed up on" : "A message nobody had picked up";
    this.addItem(ch, "", { kind: "message", what, where: clip(`${nameOf(msg.author)}: ${msg.text}`, 1000), state: "paused", follow: msg.id, route });
  }

  /** The notes waiting for a teammate in a chat, taken out of the queue. */
  private takeEvents(ch: Channel, agentId: string): string[] {
    const key = `${ch.id}:${agentId}`;
    const events = this.events.get(key) ?? [];
    this.events.delete(key);
    return events;
  }

  /** Everything that waits for a teammate goes to the list, instead of getting a turn that has no time for it. */
  private parkWaiting() {
    const waits = [...this.queue].flatMap(([agentId, ids]) => ids.map((id) => ({ id, agentId })));
    for (const key of this.again) waits.push({ id: key.split(":")[0], agentId: key.split(":")[1] });
    this.queue.clear();
    this.again.clear();
    for (const { id, agentId } of waits) {
      const ch = channels.get(id);
      if (!ch) continue;
      if (this.busy.get(agentId)?.channelId !== id) this.setActivity(ch, agentId, null);
      this.park(ch, agentId);
    }
  }

  /** One chat that waits for one teammate, with the notes it has there. */
  private park(ch: Channel, agentId: string, cause = this.causes.get(`${ch.id}:${agentId}`)) {
    const key = `${ch.id}:${agentId}`;
    const events = this.takeEvents(ch, agentId);
    this.causes.delete(key);
    const last = (cause && messages.get(ch.id)?.find((m) => m.id === cause)) || messages.get(ch.id)?.findLast((m) => m.author !== agentId && !["system", "status", "job"].includes(m.kind ?? m.author));
    const where = events.at(-1) ?? (last ? `${nameOf(last.author)}: ${last.text}` : "New messages.");
    const had = this.out.items.find((i) => i.kind === "waiting" && i.channelId === ch.id && i.agentId === agentId && !i.resumed);
    if (had) Object.assign(had, { where: clip(where, 1000), events: [...(had.events ?? []), ...events], answers: cause ?? had.answers });
    else this.addItem(ch, agentId, { kind: "waiting", what: "Messages it hadn't got to", where: clip(where, 1000), state: "paused", events, answers: cause });
  }

  /** A job that would run now waits for you instead. */
  private parkJob(ch: Channel, job: Job, allow: string[]) {
    const item = this.jobItem(ch, job) ?? this.addItem(ch, job.agentId, { kind: "job", jobId: job.id, what: `Job ${job.id}: ${job.title}`, where: job.report ?? this.lastStep(job), state: "paused" });
    item.allow = [...new Set([...(item.allow ?? []), ...allow])];
    this.settle(item, "paused");
  }

  /** Time's up, you sent the list, or the app is closing or was: what hasn't stopped is stopped now, and its last known step is its line. */
  private cutSaving(why: StoppedItem["why"]) {
    clearTimeout(this.saveTimer);
    for (const item of this.saving()) {
      item.state = "cut";
      item.why = why;
      const ch = channels.get(item.channelId);
      if (!ch) continue;
      if (item.kind === "reply") {
        this.unread(ch, item.agentId, item.seen);
        const b = this.busy.get(item.agentId);
        if (b?.item === item) {
          b.cut = true;
          b.stop();
        }
        continue;
      }
      const job = ch.jobs.find((j) => j.id === item.jobId);
      if (!job) continue;
      const asked = this.outJobs.get(job);
      const run = this.jobRuns.get(`${ch.id}:${job.id}`);
      if (item.over) {
        item.state = "done";
        // Nobody will be here when it ends, so its last words are its report.
        if (this.closing || !run) {
          const saved = savedReport(job.lastText ?? "");
          const report = asked?.read ? saved.report || noWords(saved.finished) : job.lastText || item.where;
          Object.assign(job, { status: "done", activity: undefined, endedAt: Date.now(), report });
          item.where = clip(report, 4000);
          item.events = [`[${time(Date.now())}] (event) Your job ${job.id} "${job.title}" finished just before Harmonia closed.${this.leftNote(item.left)} Its report:\n${reportInChat(report, job.id)}`];
        }
      } else if (asked) asked.cut = true;
      // Harmonia was killed, and the job had said more by then than the list has.
      else if (!run && job.lastText && item.said !== undefined && item.said !== job.lastText) item.where = clip(job.lastText, 4000);
      run?.stop();
    }
    saveChannels();
    this.saveOut();
  }

  /** The turn never happened: what it read is new again. */
  private unread(ch: Channel, agentId: string, seen?: number) {
    if (seen === undefined) delete ch.lastSeen[agentId];
    else ch.lastSeen[agentId] = seen;
  }

  /** An update restarts the app while it's on: the list keeps what's still at work, and the next build only shows it. */
  private closeHeadingOut() {
    this.closing = true;
    this.cutSaving("closed");
    for (const [agentId, b] of this.busy) {
      const ch = channels.get(b.channelId);
      if (!ch || b.item) continue;
      this.addItem(ch, agentId, { kind: "reply", what: "A reply", where: "Answering your latest message.", state: "cut", seen: b.seen, answers: b.answers, events: b.events });
      this.unread(ch, agentId, b.seen);
      b.stop();
    }
    this.parkUnsettled();
    this.parkWaiting();
    for (const key of [...this.events.keys()]) {
      const ch = channels.get(key.split(":")[0]);
      if (ch) this.park(ch, key.split(":")[1]);
    }
    saveChannels();
    this.saveOut();
  }

  /** Back on: everything in the list goes on where it was, in its own chat. Returns what couldn't, and why. */
  resumeStopped(): string[] {
    if (!this.out.on) return [];
    const back = new Map<string, string[]>(); // channel id → what goes on there, for its note
    const skipped: string[] = [];
    const wakes: { ch: Channel; item: StoppedItem }[] = [];
    const routes: { ch: Channel; msg: Message; route: Route }[] = []; // for Mozart
    clearTimeout(this.saveTimer);
    const items = this.out.items.filter((i) => !i.resumed);
    // Jobs first, so a reply that goes on is told that its jobs do too.
    items.sort((a, b) => Number(b.kind === "job") - Number(a.kind === "job"));
    this.resuming = true;
    try {
      for (const item of items) {
        const ch = channels.get(item.channelId);
        const job = item.jobId ? ch?.jobs.find((j) => j.id === item.jobId) : undefined;
        const msg = item.follow ? messages.get(item.channelId)?.find((m) => m.id === item.follow) : undefined;
        const why = !ch ? "the chat is gone" : ch.status === "archived" ? "the chat is archived" : item.kind !== "message" && !teammate(item.agentId) ? "the teammate is gone" : item.jobId && !job ? "the job is gone" : item.kind === "message" && !msg ? "the message is gone" : undefined;
        if (why) {
          if (isOpen(item)) skipped.push(`${item.chat}${item.agentId && `, ${nameOf(item.agentId)}`}: ${item.what} (${why})`);
          continue;
        }
        // On disk before it starts: a crash from here on leaves it out, and the rest still in the list.
        const goes = !!job && goesOn(item);
        const running = this.busy.get(item.agentId);
        const still = item.state === "saving" && running?.item === item; // a reply that's still being written
        if (!goes && item.agentId && !still) item.seen = ch!.lastSeen[item.agentId];
        item.resumed = true;
        this.writeOut();
        if (goes || isOpen({ ...item, resumed: false })) this.startCount(ch!);
        if (goes) {
          this.safely(() => {
            if (this.jobRuns.has(`${ch!.id}:${job!.id}`)) this.goOn.add(job!); // still stopping
            else if (!this.runningOnSession(ch!, job!)) {
              try {
                this.pickUpJob(ch!, job!, BACK_PROMPT, item.allow);
              } catch (e) {
                // Couldn't start (its agent file is missing, say): it's no longer running, and the others go on.
                Object.assign(job!, { status: "failed", activity: undefined, endedAt: Date.now() });
                this.emitJob(ch!, job!);
                this.post(ch!, { author: item.agentId, kind: "error", text: `Could not continue job ${job!.id}. ${e instanceof Error ? e.message : String(e)}` });
              }
            }
          });
          back.set(ch!.id, [...(back.get(ch!.id) ?? []), `${nameOf(item.agentId)}'s job ${job!.id}`]);
        }
        if (goes ? item.events?.length : item.kind !== "message" && (item.kind !== "job" || item.events?.length)) wakes.push({ ch: ch!, item });
        if (msg) routes.push({ ch: ch!, msg, route: item.route ?? {} });
        if (item.kind === "message") back.set(ch!.id, [...(back.get(ch!.id) ?? []), `${nameOf(msg!.author)}'s message`]);
      }
      // A crash from here until they've got going brings them back.
      const going = items.filter((i) => i.resumed && isOpen({ ...i, resumed: false }));
      this.out = { on: false, items: [], sendTo: this.out.sendTo, ...(going.length && { going }) };
      this.saveOut();
      this.landLater();
    } finally {
      this.resuming = false;
    }
    for (const { ch, item } of wakes) {
      const key = `${ch.id}:${item.agentId}`;
      const running = this.busy.get(item.agentId);
      if (item.state === "done" && !item.events?.length) continue; // that reply went out
      if (item.state === "saving" && running?.item === item && !item.refused) continue; // it's still at it, and ends as usual
      const jobs = items.filter((i) => i.resumed && i.kind === "job" && i.channelId === ch.id && i.agentId === item.agentId && goesOn(i)).map((i) => i.jobId);
      const note = item.refused
        ? `${USER_NAME} is back. A job you wanted to start here was refused while Harmonia was closing (${item.refused.join("; ")}): start it now if it's still wanted.`
        : item.kind === "reply"
          ? `${USER_NAME} is back. Harmonia was closing while you were answering here, so that reply never went out. Anything you did with tools did happen. Answer now.`
          : BACK_NOTE;
      this.events.set(key, [...(item.state === "saving" ? [] : (item.events ?? [])), ...(this.events.get(key) ?? [])]);
      this.queueEvent(ch, item.agentId, note + (jobs.length ? ` Your job${jobs.length > 1 ? "s" : ""} ${jobs.join(", ")} here go${jobs.length > 1 ? "" : "es"} on: don't start ${jobs.length > 1 ? "them" : "it"} again.` : ""));
      if (item.kind !== "job") back.set(ch.id, [...(back.get(ch.id) ?? []), item.kind === "reply" ? `${nameOf(item.agentId)}'s reply` : `messages for ${nameOf(item.agentId)}`]);
    }
    for (const [id, what] of back) this.post(channels.get(id)!, { author: "system", text: `Back on. Going on where it stopped: ${what.join(", ")}.`, meta: { via: "slack" } });
    for (const { ch, item } of wakes) {
      if (this.events.has(`${ch.id}:${item.agentId}`)) this.wake(ch, item.agentId, item.answers ? messages.get(ch.id)?.find((m) => m.id === item.answers) : undefined);
    }
    for (const { ch, msg, route } of routes) this.coordinate(ch, msg, route.waitingOn, route.addressed, route.asked, BACK_NOTE);
    return skipped;
  }

  private landLater() {
    clearTimeout(this.landTimer);
    if (!this.out.going) return;
    this.landTimer = setTimeout(
      () =>
        this.safely(() => {
          // One that was still stopping when you came back only goes on once it has.
          this.landed((i) => ![...this.goOn].some((j) => j.id === i.jobId && channels.get(i.channelId)?.jobs.includes(j)));
          this.landLater();
        }),
      this.landWithin,
    );
  }
  private resuming = false; // the list is being picked up: its jobs may run, though it's still on

  /**
   * Back on, but nothing goes on by itself: what stopped goes to one teammate, in your DM with it, and it's next time's
   * default. The message is on disk before the list is cleared, so a crash can't lose both. Returns why it couldn't.
   */
  sendStopped(dm: Channel): string | undefined {
    if (!this.out.on) return;
    delete this.out.tell; // you're back: nothing is about to close
    this.cutSaving("sent"); // whoever is still saving stops now, so the list is complete
    this.tellClosed(true);
    const items = this.out.items.filter(isOpen);
    if (items.length) {
      // There already, if it couldn't be saved the first time. More may have stopped since.
      const text = listMessage(items);
      const sent = messages.get(dm.id)?.find((m) => m.meta?.headingOut === this.out.since);
      if (!sent) this.post(dm, { author: "system", text, meta: { headingOut: this.out.since } });
      else if (sent.text !== text) {
        sent.text = text;
        saveMessages(dm.id);
        this.emit({ type: "update", channelId: dm.id, message: sent });
      }
      if (!saveNow()) return "Couldn't save the message with the list, so nothing was cleared. Is the disk full?";
    }
    this.passOn(dm);
  }

  /** The list is in the DM: it's cleared, and each teammate gets back what was its own. */
  private passOn(dm: Channel) {
    const items = this.out.items.filter(isOpen);
    this.out = { on: false, items: [], sendTo: dm.dm };
    this.saveOut();
    for (const item of items) {
      const ch = channels.get(item.channelId);
      const job = item.jobId ? ch?.jobs.find((j) => j.id === item.jobId) : undefined;
      if (!ch) continue;
      // An answered card starts nothing any more, so the job no longer waits on one.
      if (job?.status === "blocked" && !this.waitsOnCard(ch, job)) {
        Object.assign(job, { status: "stopped", endedAt: Date.now() });
        this.emitJob(ch, job);
      }
      // Its own teammate reads this when it's next woken there.
      const key = `${ch.id}:${item.agentId}`;
      if (item.events?.length) this.events.set(key, [...item.events, ...(this.events.get(key) ?? [])]);
      if (job && goesOn(item))
        this.queueEvent(ch, item.agentId, `Your job ${job.id} "${job.title}" stopped when Harmonia closed, and hasn't been resumed. Continue it (continue_job) only if ${USER_NAME} asks.${job.unreadPrompt ? " It may not have read what it was last told: give it that again then, and have it check first what's done or sent." : ""}`);
    }
    saveChannels();
    if (!items.length) return;
    this.startCount(dm);
    this.wake(dm, dm.dm!);
  }

  // ---------- Chat turns (the six TeamAgents sessions) ----------

  private queueEvent(ch: Channel, agentId: string, text: string) {
    const key = `${ch.id}:${agentId}`;
    this.events.set(key, [...(this.events.get(key) ?? []), `[${time(Date.now())}] (event) ${text}`]);
    this.turnsLeft.set(ch.id, Math.max(this.turnsLeft.get(ch.id) ?? 0, 2));
  }

  /**
   * Asks a teammate to read a channel and reply. A teammate busy in another channel gets to it after that turn.
   * `cause`: the message it's woken for, which its answer then answers (meta.answers: Slack puts the answer in that
   * message's thread). Woken for anything else (a job report, a decision on a card), it answers in the channel.
   */
  private wake(ch: Channel, agentId: string, cause?: Message) {
    if (ch.status === "archived" || this.closing) return;
    if (cause) this.causes.set(`${ch.id}:${agentId}`, cause.id);
    else this.causes.delete(`${ch.id}:${agentId}`);
    const b = this.busy.get(agentId);
    if (b) {
      if (b.channelId === ch.id) this.again.add(`${ch.id}:${agentId}`);
      else {
        const q = this.queue.get(agentId) ?? [];
        if (!q.includes(ch.id)) q.push(ch.id);
        this.queue.set(agentId, q);
        const busyIn = channels.get(b.channelId);
        this.setActivity(ch, agentId, `busy in ${busyIn ? shownAs(busyIn) : "another channel"}, then here`);
        this.emitSessions();
      }
      return;
    }
    if (!this.tryStart(ch, agentId)) this.next(agentId);
  }

  /**
   * Drops the teammate's running chat turn in this channel, so the wake that follows reads everything again in a new one.
   * Its words are never posted: the turn's end (in `start`) skips them. A reply already out isn't a running turn, so it
   * stays. Jobs are left alone, and so is whatever the turn already did with tools (`start` tells the new turn).
   */
  private interrupt(ch: Channel, agentId: string) {
    const b = this.busy.get(agentId);
    if (!b || b.channelId !== ch.id || b.restart) return;
    b.restart = true;
    b.stop();
  }

  /** The next channel waiting for this teammate, if any. */
  private next(agentId: string) {
    const q = this.queue.get(agentId) ?? [];
    while (q.length && !this.busy.has(agentId)) {
      const ch = channels.get(q.shift()!);
      if (ch && this.tryStart(ch, agentId)) break;
    }
    this.emitSessions();
  }

  /**
   * `start`, but a throw while setting the turn up (a missing agent file, say) becomes an error card from the teammate
   * instead of ending the server. What `start` had already changed goes back, so it's as if the turn never began.
   */
  private tryStart(ch: Channel, agentId: string): boolean {
    const key = `${ch.id}:${agentId}`;
    const before = {
      left: this.turnsLeft.get(ch.id),
      hadSeen: agentId in ch.lastSeen,
      seen: ch.lastSeen[agentId],
      events: this.events.get(key),
      cause: this.causes.get(key),
      session: agentSessions[agentId],
    };
    try {
      return this.start(ch, agentId);
    } catch (e) {
      console.error(`Could not start ${agentId}'s turn in ${ch.id}:`, e);
      if (before.left === undefined) this.turnsLeft.delete(ch.id);
      else this.turnsLeft.set(ch.id, before.left);
      if (before.hadSeen) ch.lastSeen[agentId] = before.seen!;
      else delete ch.lastSeen[agentId];
      if (before.events) this.events.set(key, before.events);
      if (before.cause) this.causes.set(key, before.cause);
      if (before.session) agentSessions[agentId] = before.session;
      else delete agentSessions[agentId];
      for (const [token, turn] of this.turns) if (turn.channelId === ch.id && turn.agentId === agentId) this.turns.delete(token);
      this.busy.delete(agentId);
      this.setActivity(ch, agentId, null);
      saveChannels();
      this.emitSessions();
      const why = e instanceof Error && (e as NodeJS.ErrnoException).code === "ENOENT" ? `A file it needs is missing: ${(e as NodeJS.ErrnoException).path ?? e.message}` : e instanceof Error ? e.message : String(e);
      this.post(ch, { author: agentId, kind: "error", text: `Could not start this turn. ${why}` });
      return false;
    }
  }

  /** The count starts over (you wrote, or decided something): the setting as it is now applies from here. */
  private startCount(ch: Channel) {
    const limit = pauseAfterTurns();
    this.turnsLeft.set(ch.id, limit);
    this.turnLimits.set(ch.id, limit);
  }

  /**
   * The chat is out of turns: the teammate waits for you. One pause message per stop, with every teammate it held back,
   * so its Continue button wakes them all. A stop is the time since your last message.
   */
  private hold(ch: Channel, agentId: string) {
    const all = messages.get(ch.id) ?? [];
    const since = all.slice(all.findLastIndex((m) => m.author === "user") + 1);
    const p = since.findLast((m) => m.meta?.paused?.status === "pending");
    // Kept on the message, not only in `causes`: a restart in between still puts its answer in the right thread.
    const held = { id: agentId, ...(this.causes.has(`${ch.id}:${agentId}`) && { cause: this.causes.get(`${ch.id}:${agentId}`) }), seen: ch.lastSeen[agentId] ?? -1 };
    if (!p) {
      const limit = this.turnLimits.get(ch.id) ?? pauseAfterTurns();
      this.post(ch, { author: "system", text: `Paused after ${limit} turn${limit === 1 ? "" : "s"}. Reply to keep the team going.`, meta: { paused: { agents: [held], status: "pending" } } });
      return;
    }
    const agents = p.meta!.paused!.agents;
    const i = agents.findIndex((a) => (typeof a === "string" ? a : a.id) === agentId);
    if (i >= 0) agents[i] = held;
    else agents.push(held);
    saveMessages(ch.id);
  }

  /** Your message closes the pauses in the channel: it's what wakes the team now, and an old Continue would uncap it. */
  private closePauses(ch: Channel) {
    let closed = false;
    for (const m of messages.get(ch.id) ?? []) {
      if (m.meta?.paused?.status !== "pending") continue;
      m.meta.paused.status = "replied";
      closed = true;
      this.emit({ type: "update", channelId: ch.id, message: m });
    }
    if (closed) saveMessages(ch.id);
  }

  /** Continue on a pause message: as if you replied, without a message. The teammates it held back carry on. */
  continueAfterPause(ch: Channel, messageId: string): string | undefined {
    const all = messages.get(ch.id) ?? [];
    const at = all.findIndex((m) => m.id === messageId);
    const msg = all[at];
    const p = msg?.meta?.paused;
    if (!msg || !p) return "That pause is gone.";
    // A pause your message closed (or one from before a message of yours, should one have slipped by) stays closed.
    if (p.status === "replied" || all.slice(at + 1).some((m) => m.author === "user")) {
      if (p.status === "pending") this.closePauses(ch);
      return "You already replied.";
    }
    if (p.status !== "pending") return "Already continued.";
    if (ch.status === "archived") return "This channel is archived.";
    if (this.out.on) return OUT_REFUSED;
    p.status = "continued";
    saveMessages(ch.id);
    this.emit({ type: "update", channelId: ch.id, message: msg });
    this.startCount(ch);
    for (const held of p.agents) {
      const a = typeof held === "string" ? { id: held } : held;
      // Only one still held: it has read nothing more since the pause (a turn here since, after a tool approval say,
      // already caught up). A reset session or a failed turn puts lastSeen back, which still needs the wake. One at work in another channel is woken anyway: `wake` queues it there.
      if (!teammate(a.id) || (a.seen !== undefined && (ch.lastSeen[a.id] ?? -1) > a.seen)) continue;
      this.wake(ch, a.id, a.cause ? all.find((m) => m.id === a.cause) : undefined);
    }
  }

  /** One turn of the teammate's chat session for this channel. False when there was nothing to do. */
  private start(ch: Channel, agentId: string): boolean {
    const key = `${ch.id}:${agentId}`;
    // Off applies at once: a channel with no count yet (after a restart) mustn't pause either.
    const left = pauseAfterTurns() === Infinity ? Infinity : (this.turnsLeft.get(ch.id) ?? 0);
    if (left <= 0) {
      this.setActivity(ch, agentId, null);
      this.hold(ch, agentId);
      return false;
    }
    const all = messages.get(ch.id) ?? [];
    const seen = ch.lastSeen[agentId];
    // Its own messages are skipped, except permission cards: the user's decision on them is news.
    const fresh = all.slice(seen ?? Math.max(0, all.length - 30)).filter((m) => (m.author !== agentId || m.kind === "permission") && m.kind !== "status");
    const events = this.events.get(key) ?? [];
    if (!fresh.length && !events.length) {
      this.setActivity(ch, agentId, null);
      return false;
    }
    this.events.delete(key);
    const answers = this.causes.get(key);
    this.causes.delete(key);
    this.turnsLeft.set(ch.id, left - 1);
    ch.lastSeen[agentId] = all.length;
    saveChannels();
    this.emit({ type: "channel", channel: ch }); // read ticks on the user's messages
    // What an emoji-only reply reacts to: the latest message it read from someone else.
    const target = fresh.findLast((m) => m.author !== agentId && m.author !== "system" && m.kind !== "job" && m.kind !== "status")?.id;

    const where = `${placeOf(ch)} (folder ${ch.cwd}${ch.task ? `, ClickUp task ${ch.task.id}: ${ch.task.url}` : ""})`;
    const intro = seen === undefined ? `You're new in ${where}. Recent messages there:` : `New in ${where} since you last read it:`;
    // Queued events carry only a time: if the day turned since the last message, they get their own day line.
    const lastDay = fresh.length ? dateText(fresh[fresh.length - 1].ts) : "";
    const lines = [...catchUpLines(fresh, ch.id), ...(events.length && lastDay !== dateText(Date.now()) ? [dayLine(Date.now())] : []), ...events];
    const voiced = fresh.findLast((m) => m.author === "user" && m.meta?.voice);
    const language = voiced ? keepLanguage(all, voiced) : "";
    const prompt = `${intro}\n${lines.join("\n")}\n\n${language ? `${language}\n` : ""}${this.out.on ? `${OUT_NOTE}\n` : ""}Write your next message in ${placeOf(ch)}, or (no reply) if nothing here is waiting on you. Now: ${nowText(Date.now())}.`;

    const had = agentSessions[agentId];
    const resume = !!had;
    const session: AgentSession = had ?? { sessionId: crypto.randomUUID(), createdAt: Date.now(), turns: 0, cost: 0, cacheRead: 0, inputTotal: 0 };
    agentSessions[agentId] = session;

    // The job tools reach back through a token that's only good for this turn.
    const token = crypto.randomUUID();
    const tools = this.chatTools(ch, agentId);
    const startJob = tools.startJob;
    tools.startJob = (input) => {
      const r = startJob(input);
      if (/^Started job/i.test(r)) busy.started.push(r.split("\n")[0]);
      // Asked before you headed out, refused since: it's in the list, or the ask would be lost.
      if (r === OUT_REFUSED && busy.item) {
        (busy.item.refused ??= []).push(String(input.title));
        this.saveOut();
      }
      return r;
    };
    this.turns.set(token, { channelId: ch.id, agentId, tools });
    const t = teammate(agentId)!;

    let stopped = false;
    let said: string | undefined; // the turn's latest words, not yet followed by a tool call
    let holding: ReturnType<typeof setTimeout> | undefined; // the turn's one hold-on line, waiting to go out
    const busy: Busy = { channelId: ch.id, stop: () => {}, activity: "thinking", seen, events, answers, started: [] };
    this.busy.set(agentId, busy);
    this.setActivity(ch, agentId, "typing");
    this.emitSessions();

    // Stub mode: a message that asks for a job gets one, as a real chat session would.
    // The stub reads your newest message, not the notes (job reports, a dropped turn's job) that come after it.
    const ask = lines.findLast((l) => !l.includes("(event)")) ?? "";
    if (STUB && /\bjob\b/i.test(ask)) tools.startJob({ title: "Stub job", brief: ask });
    if (STUB && /\bneed a tool\b/i.test(ask)) tools.requestTool({ tools: ["clickup_delete_task"], reason: "Stub: to delete the duplicate task." });

    const chatTools = chatToolsFor(readAgent(agentId).tools);
    const run = runAgent({
      agentId,
      cwd: TEAM_AGENTS,
      prompt,
      sessionId: session.sessionId,
      resume,
      title: chatTitle(agentId),
      onStuck: (pids) => this.sayStuck(ch, `${nameOf(agentId)}'s reply`, `stop the reply: until that process is gone, ${nameOf(agentId)} can't answer in any chat`, pids),
      stuckAfter: this.stuckAfter,
      allowedTools: [],
      systemPrompt: chatPrompt(agentId),
      compact: t.chatCompact,
      // Nothing handles a chat turn's denials (only jobs show Allow / Deny cards), so a blocked tool would just fail. The
      // chat side has no file-edit tools, and its quick lookups must not stop for cards: it stays on bypass, sandbox or
      // not, as long as it has its restricted tool list. With every tool (no list) and no sandbox, the channel's mode rules.
      permissionMode: sandboxActive() || chatTools ? CLAUDE_PERMISSION_MODE.bypass : CLAUDE_PERMISSION_MODE[permissionModeOf(ch)],
      chat: {
        model: t.chatModel,
        effort: t.chatEffort,
        tools: chatTools,
        mcpConfig: JSON.stringify({
          mcpServers: {
            team: { command: jobToolsCommand()[0], args: jobToolsCommand().slice(1), env: { HARMONIA_URL: this.serverUrl, HARMONIA_TURN: token, HARMONIA_JOB_MODEL: jobModelOf(agentId) ?? "" } },
          },
        }),
      },
      onActivity: (s) => {
        const status = /start_job/.test(s) ? "starting a job" : /read_job/.test(s) ? "reading a job" : /check_jobs/.test(s) ? "checking jobs" : /message_job/.test(s) ? "messaging a job" : /stop_job/.test(s) ? "stopping a job" : /request_tool/.test(s) ? "asking for a tool" : s;
        busy.activity = status;
        this.setActivity(ch, agentId, status);
        this.emitSessions();
      },
      // Words right before a tool call ("checking", "hold on") are a hold-on line. Only the first one in a turn, and only
      // if the answer is still not there 3 seconds later: a quick answer comes alone.
      onText: (text) => void (said = text),
      onTool: () => {
        const text = said?.trim().split("\n")[0];
        said = undefined;
        if (holding || !text || NO_REPLY.test(text) || EMOJI_ONLY.test(text)) return;
        holding = setTimeout(() => {
          try {
            if (!stopped && this.busy.get(agentId) === busy) this.post(ch, { author: agentId, text, meta: { interim: true, ...(answers && { answers }) } });
          } catch (e) {
            console.error("Hold-on line failed:", e);
          }
        }, HOLD_ON_AFTER);
      },
    });
    busy.stop = () => ((stopped = true), run.stop());

    busy.done = run.done;
    run.done
      .catch((e): RunResult => ({ text: String(e), sessionId: session.sessionId, isError: true, denials: [] }))
      .then((r) => {
        recordResult("chat", r, { agentId, channelId: ch.id });
        clearTimeout(holding);
        if (this.closing) return; // cut off by an update: the next build gives it the same messages again
        this.turns.delete(token);
        this.busy.delete(agentId);
        this.setActivity(ch, agentId, null);
        const lost = r.isError && resume && /no conversation found/i.test(r.text);
        if (r.isError && (!resume || lost)) delete agentSessions[agentId]; // the next turn starts a new session
        else
          Object.assign(session, {
            lastAt: Date.now(),
            turns: session.turns + 1,
            cost: session.cost + (r.cost ?? 0),
            context: r.context ?? session.context,
            cacheRead: session.cacheRead + (r.cacheRead ?? 0),
            inputTotal: session.inputTotal + (r.inputTotal ?? 0),
          });
        saveAgentSessions();
        if (r.isError || busy.restart || busy.cut) {
          // The turn never happened: what it should have read is still unread (Try again re-reads it).
          this.unread(ch, agentId, lost ? undefined : seen);
          // A turn cut off for "Heading out" has them in its item.
          if (events.length && !busy.cut) this.events.set(key, [...events, ...(this.events.get(key) ?? [])]);
          // Only a job needs a word: it's running and the same ask would start it twice. The turn's other tool calls are in its session.
          if (busy.restart && busy.started.length)
            this.queueEvent(
              ch,
              agentId,
              `${USER_NAME} wrote again while you were answering here, so that reply never went out. Jobs you started in it are running (${busy.started.join("; ")}): don't start them again.`,
            );
          saveChannels();
        }
        if (lost) {
          // Its session file is gone (deleted, or another machine): start over in a new one.
          this.turnsLeft.set(ch.id, (this.turnsLeft.get(ch.id) ?? 0) + 1);
          this.again.add(key);
        } else if (!stopped) this.afterReply(ch, agentId, r, target, answers, busy.item);
        // After the reply is out, and who it names is in the list: this can turn the bar green.
        if (busy.item && !busy.cut) this.replyEnded(busy.item, stopped && !busy.restart, r.isError || !!busy.restart);
        if (!busy.cut && !busy.restart && !lost) this.landed((i) => i.channelId === ch.id && (i.kind === "message" || (i.agentId === agentId && !(i.kind === "job" && goesOn(i)))));
        // Other channels that waited go first, then this one again if more came in meanwhile. Notes alone don't wake one
        // that was cut off for "Heading out": it reads them when it's next woken.
        if (this.again.delete(key) || (this.events.has(key) && !busy.cut)) {
          const q = this.queue.get(agentId) ?? [];
          if (!q.includes(ch.id)) q.push(ch.id);
          this.queue.set(agentId, q);
        }
        this.next(agentId);
      });
    return true;
  }

  /** A reply that was going when you headed out has ended. */
  private replyEnded(item: StoppedItem, stopped: boolean, dropped: boolean) {
    item.events = []; // read, or back with the notes for the next turn
    if (stopped) return this.settle(item, "done", STOPPED_BY_YOU);
    if (dropped) return this.settle(item, "paused");
    if (item.refused) return this.settle(item, "paused", `Wanted to start: ${item.refused.join("; ")}.`);
    this.settle(item, "done", "The reply is in the chat.");
  }

  /** `item`: the reply's line in the "Heading out" list, when it was going before you pressed the button. */
  private afterReply(ch: Channel, agentId: string, r: RunResult, target?: string, answers?: string, item?: StoppedItem) {
    // "(no reply)": the teammate read the channel and decided it isn't its turn. Nothing is posted or woken.
    if (!r.isError && NO_REPLY.test(r.text.trim())) return;
    // Only an emoji: a reaction on the message it answers, like WhatsApp. Nobody is woken.
    if (!r.isError && EMOJI_ONLY.test(r.text.trim())) return target ? this.react(ch, target, agentId, r.text.trim()) : undefined;
    const cached = r.inputTotal ? r.cacheRead! / r.inputTotal : undefined;
    const on = answers ? { answers } : undefined;
    if (r.isError) this.post(ch, { author: agentId, kind: "error", text: r.text || "The run failed.", meta: on });
    else if (r.text) {
      const parts = bubbles(r.text);
      const { first, after } = this.postBubbles(ch, agentId, parts, { cost: r.cost, tokens: r.tokens, cached, ...on });
      const asksUser = mentions(r.text).includes("user");
      // A question to the user makes the user's next plain message go to this teammate.
      if (asksUser) ch.waitingOn = agentId;
      // Handoffs (@Name) wake their teammates, unless the mention is part of the question to the user. Otherwise the
      // channel's Mozart decides whether anyone follows up. Both wait until all the bubbles are out, so the turn they
      // start reads the whole reply. A question to the user waits for the user. In a DM there's nobody else to wake,
      // and nobody for Mozart to pick.
      const to = ch.dm ? [] : handoffs(r.text).filter((id) => id !== agentId);
      const follow = !ch.dm && first && !to.length && !asksUser && (this.turnsLeft.get(ch.id) ?? 0) > 0;
      const parkHandoffs = () => {
        for (const id of to) this.park(ch, id, first?.id);
      };
      if (this.out.on) {
        parkHandoffs();
        // Someone may still have to follow up ("Murphy, can you try it?"): Mozart says when you're back. Not on a brief
        // answer you got meanwhile, which has nothing to follow.
        if (follow && item && this.out.items.includes(item)) item.follow = first!.id;
        this.saveOut();
      } else if (to.length || follow) {
        const park = () => {
          parkHandoffs();
          if (follow) this.parkMessage(ch, first!, {});
        };
        this.unsettled.add(park);
        setTimeout(
          () =>
            this.safely(() => {
              if (!this.unsettled.delete(park)) return; // you headed out meanwhile: it's in the list
              for (const id of to) this.wake(ch, id, first);
              if (follow) this.coordinate(ch, first!);
            }),
          after,
        );
      }
    }
    saveChannels();
    this.emit({ type: "channel", channel: ch });
  }

  /**
   * The first bubble goes out now; each next one after a short "typing" pause, timed to its length. Returns the first
   * bubble and when the last one is out (ms from now).
   */
  private postBubbles(ch: Channel, agentId: string, parts: string[], meta: Message["meta"]): { first?: Message; after: number } {
    if (!parts.length) return { after: 0 };
    const first = this.post(ch, { author: agentId, text: parts[0], meta });
    const rest = parts.slice(1);
    let out = 0;
    const postNext = () => {
      this.post(ch, { author: agentId, text: rest[out++], ...(meta?.answers && { meta: { answers: meta.answers } }) });
      if (out === rest.length) this.typing.delete(postRest);
    };
    const postRest = () => {
      if (!this.busy.has(agentId)) this.setActivity(ch, agentId, null);
      while (out < rest.length) postNext();
    };
    if (rest.length) this.typing.add(postRest);
    if (this.out.on) postRest(); // no pauses then: the Mac may go down as soon as the bar is green
    if (out === rest.length) return { first, after: 0 };
    let at = 0;
    rest.forEach((part, n) => {
      setTimeout(() => this.safely(() => out <= n && (this.busy.has(agentId) || this.setActivity(ch, agentId, "typing"))), at + 100);
      at += Math.min(1500, Math.max(600, part.length * 15));
      setTimeout(() => this.safely(() => {
        if (out > n) return;
        if (!this.busy.has(agentId)) this.setActivity(ch, agentId, null);
        postNext();
      }), at);
    });
    return { first, after: at + 50 };
  }

  /** Runs a timer's work so a failure in it is logged, not fatal. */
  private safely(fn: () => unknown) {
    try {
      fn();
    } catch (e) {
      console.error("Timer callback failed:", e);
    }
  }

  /** A teammate's emoji on a message. One reaction per teammate per message; a new one replaces it. */
  private react(ch: Channel, messageId: string, agentId: string, emoji: string) {
    const msg = (messages.get(ch.id) ?? []).find((m) => m.id === messageId);
    if (!msg) return;
    msg.meta ??= {};
    msg.meta.reactions = [...(msg.meta.reactions ?? []).filter((x) => x.by !== agentId), { by: agentId, emoji }];
    saveMessages(ch.id);
    this.emit({ type: "update", channelId: ch.id, message: msg });
  }

  /** A job tool call from a chat session, by its turn token. */
  turnTool(token: string, tool: string, input: any): { text?: string; error?: string } {
    const turn = this.turns.get(token);
    if (!turn) return { error: "This turn is over." };
    try {
      if (tool === "start_job") {
        if (typeof input?.title !== "string" || typeof input?.brief !== "string" || !input.brief.trim()) return { text: "start_job needs a title and a brief." };
        if (typeof input.done_when !== "string" || !input.done_when.trim())
          return { text: "start_job needs done_when: what finished looks like and how the job can check it. Nothing was started; call it again with done_when." };
        const ok = Array.isArray(input.approved_actions) ? input.approved_actions : undefined;
        if (!ok || !ok.length || ok.some((a: unknown) => typeof a !== "string" || !APPROVALS.includes(a)))
          return { text: `start_job needs approved_actions: a list with some of ${APPROVALS.join(", ")} (what ${USER_NAME} said yes to in this chat), or ["none"]. Nothing was started; call it again with approved_actions.` };
        if (ok.includes("none") && ok.length > 1) return { text: 'approved_actions has "none" together with other actions. Use ["none"] alone, or list only what was approved. Nothing was started.' };
        return { text: turn.tools.startJob(input) };
      }
      if (tool === "check_jobs") return { text: turn.tools.checkJobs() };
      if (tool === "read_job") return { text: turn.tools.readJob(String(input?.job_id ?? "")) };
      if (tool === "message_job") {
        const text = typeof input?.text === "string" ? input.text.trim() : "";
        if (!text) return { text: "message_job needs a job_id and a text. Nothing was sent." };
        const ok = input.approved_actions;
        if (ok !== undefined && (!Array.isArray(ok) || ok.some((a: unknown) => typeof a !== "string" || !APPROVALS.includes(a)) || (ok.includes("none") && ok.length > 1)))
          return { text: `approved_actions is a list with some of ${APPROVALS.join(", ")} ("none" only alone), or left out. Nothing was sent.` };
        return { text: turn.tools.messageJob(String(input?.job_id ?? "").trim(), text, ok) };
      }
      if (tool === "stop_job") return { text: turn.tools.stopJob(String(input?.job_id ?? "")) };
      if (tool === "request_tool") return { text: turn.tools.requestTool(input) };
      return { error: `Unknown tool ${tool}.` };
    } catch (err) {
      return { text: `The tool failed: ${String(err)}` };
    }
  }

  // ---------- Jobs (their own Claude Code sessions, in the channel's folder) ----------

  private chatTools(ch: Channel, agentId: string): ChatTools {
    // The job's latest progress update (the card it posts every few minutes), without its title line. Chat turns skip these cards.
    const latestUpdate = (j: Job) => {
      const m = (messages.get(ch.id) ?? []).findLast((x) => x.kind === "status" && x.meta?.jobId === j.id && x.ts >= j.startedAt);
      return m && { at: time(m.ts), text: m.text.split("\n").slice(1).join("\n").trim() };
    };
    return {
      startJob: (input) => this.startJob(ch, agentId, input),
      checkJobs: () => {
        const list = ch.jobs.filter((j) => j.kind === "job").slice(-15);
        if (!list.length) return "No jobs in this channel yet.";
        return list
          .map((j) => {
            const u = j.status === "running" ? latestUpdate(j) : undefined;
            const flat = u?.text.replace(/\s+/g, " ");
            return `${j.id} · ${nameOf(j.agentId)} · ${j.status}${j.activity ? ` (${j.activity})` : ""} · ${j.title}${flat ? `\n  latest progress (${u!.at}): ${flat.length > 300 ? flat.slice(0, 299) + "…" : flat}` : ""}`;
          })
          .join("\n");
      },
      readJob: (jobId) => {
        const j = ch.jobs.find((x) => x.id === jobId.trim() && x.kind === "job");
        if (!j) return `There's no job ${jobId} in this channel.`;
        const report = j.report ? clip(j.report, 20000) : j.status === "running" ? "(none yet, it's still running)" : "(none)";
        const u = j.status === "running" ? latestUpdate(j) : undefined;
        const progress = u ? `\n\nLatest progress (${u.at}):\n${u.text}` : "";
        const sent = (j.messages ?? []).map((m) => `\n\nMessage sent at ${time(m.at)}${m.read ? "" : " (not read)"}:\n${m.text}`).join("");
        return `Job ${j.id} · ${j.title}\nTeammate: ${nameOf(j.agentId)}\nStatus: ${j.status}${j.activity ? ` (${j.activity})` : ""}${progress}\n\nBrief:\n${j.brief}${sent}\n\nReport:\n${report}`;
      },
      messageJob: (jobId, text, approved) => this.messageJob(ch, agentId, jobId, text, approved),
      stopJob: (jobId) => this.stopJob(ch, jobId),
      requestTool: (input) => this.requestTool(ch, agentId, input),
    };
  }

  private requestTool(ch: Channel, agentId: string, input: { tools?: unknown; reason?: unknown }): string {
    const names = (Array.isArray(input?.tools) ? input.tools : [input?.tools]).filter((x) => typeof x === "string") as string[];
    const reason = String(input?.reason ?? "").trim();
    if (!names.length || !reason) return "request_tool needs tools (a list of names) and a reason.";
    const { found, unknown } = resolveTools(names);
    if (unknown.length)
      return unknown
        .map((u) => {
          const like = suggestTools(u);
          return `There's no tool called ${u}.${like.length ? ` Did you mean: ${like.join(", ")}?` : ""}`;
        })
        .join("\n") + "\nNothing was asked. Fix the names and call request_tool again.";
    const have = new Set(readAgent(agentId).tools);
    const missing = have.size ? found.filter((t) => !t.grants.every((g) => have.has(g))) : [];
    if (!missing.length) return `You already have ${found.map((t) => t.name).join(", ")}. If it isn't in your tool list, load it with ToolSearch.`;
    const pending = (messages.get(ch.id) ?? []).find(
      (m) => m.meta?.toolRequest?.status === "pending" && m.meta.toolRequest.agentId === agentId && missing.every((t) => m.meta!.toolRequest!.tools.some((x) => x.name === t.name)),
    );
    if (pending) return "That request is already waiting on the user's card in this channel.";
    this.post(ch, { author: agentId, kind: "tools", text: "", meta: { toolRequest: { agentId, tools: missing, reason: reason.slice(0, 400), status: "pending" }, ...this.answering(ch.id, agentId) } });
    return `Asked ${USER_NAME}: a card with Approve / Deny for ${missing.map((t) => t.name).join(", ")} is in ${placeOf(ch)}. Their answer reaches you as an event. Don't ask again in your message; say in a line what you'll do once it's approved, or (no reply).`;
  }

  /** A message from a teammate's chat side to a job of its own, while that works (message_job). */
  private messageJob(ch: Channel, agentId: string, jobId: string, text: string, approved: string[] = []): string {
    const job = ch.jobs.find((j) => j.id === jobId && j.kind === "job");
    if (!job) return `Not delivered: there's no job ${jobId} in this channel.`;
    if (job.agentId !== agentId) return `Not delivered: job ${jobId} is ${nameOf(job.agentId)}'s, and you can only message your own.`;
    const key = `${ch.id}:${jobId}`;
    if (this.out.on) return `Not delivered: ${USER_NAME} is heading out and Harmonia is about to close, so jobs are stopping.`;
    const run = this.jobRuns.get(key);
    if (!run) {
      if (job.status === "blocked" || this.waitsOnCard(ch, job))
        return `Not delivered: job ${jobId} is waiting for ${USER_NAME}'s decision on a permission card. Wait for that, and don't continue the job meanwhile: once allowed, it runs again and you can message it.`;
      return `Not delivered: job ${jobId} isn't running (${job.status}). To give it this, use start_job with continue_job "${jobId}".`;
    }
    if (this.stopping.has(key)) return `Not delivered: job ${jobId} is being stopped. Once it has, use start_job with continue_job "${jobId}".`;
    const yes = approved.filter((a) => a !== "none");
    const m: JobMessage = { id: crypto.randomUUID(), at: Date.now(), text, ...(yes.length && { approved: yes }) };
    if (!run.send(m.id, composeJobMessage(agentId, m)))
      return job.unreadPrompt && !this.answered.has(job)
        ? `Not delivered: job ${jobId} hasn't started yet, it waits for a run from before Harmonia closed to end. Send it again once the job is at work.`
        : `Not delivered: job ${jobId} has already given its answer and is closing. When its report reaches you, use start_job with continue_job "${jobId}".`;
    (job.messages ??= []).push(m);
    this.logStep(job, `message from its chat side: ${text}`);
    saveChannels();
    this.emitJob(ch, job);
    return `Sent to job ${jobId}. It reads it after the tool call it's in now. If it ends without reading it, you're told here.`;
  }

  stopJob(ch: Channel, jobId: string): string {
    const run = this.jobRuns.get(`${ch.id}:${jobId}`);
    if (!run) return `Job ${jobId} isn't running.`;
    this.stopping.add(`${ch.id}:${jobId}`);
    run.stop();
    return `Stopping job ${jobId}.`;
  }

  /**
   * The user's feedback on a teammate's message: posted in the channel as a reply to it, then a job where that
   * teammate reviews how its rules led to the message and amends its own instructions (feedback-rules.md).
   */
  /** `from.via`: given in Slack (a DM after a ⚠️), so the bridge keeps it out of the Slack conversation. */
  feedback(ch: Channel, messageId: string, text: string, from: { via?: "slack" } = {}): string | undefined {
    const all = messages.get(ch.id) ?? [];
    const i = all.findIndex((m) => m.id === messageId);
    const target = all[i];
    if (!target || !teammate(target.author)) return "Feedback goes on a teammate's message.";
    if (this.out.on) return OUT_REFUSED; // before it's posted: feedback is a job
    const agentId = target.author;
    const job = target.meta?.jobId ? ch.jobs.find((j) => j.id === target.meta!.jobId) : undefined;
    this.post(ch, {
      author: "user",
      text,
      meta: { replyTo: { id: target.id, author: agentId, text: replyText(target).slice(0, 300) }, feedbackFor: agentId, ...(from.via && { via: from.via }) },
    });
    const t = teammate(agentId)!;
    const prompt = fill(RULES.feedback, {
      user: USER_NAME,
      what: job ? `your job ${job.id} "${job.title}"` : "one of your messages",
      channel: placeOf(ch),
      feedback: text,
      time: new Date(target.ts).toISOString(),
      message: line(target, ch.id),
      job: job
        ? `\nThe job: brief\n<brief>\n${clip(job.brief, 4000)}\n</brief>\nreport\n<report>\n${clip(job.report ?? "(none yet)", 6000)}\n</report>\nIts whole run is Claude Code session ${job.sessionId} (~/.claude/projects/*/${job.sessionId}.jsonl).\n`
        : "",
      messagesFile: join(DATA, "messages", `${ch.id}.json`),
      history: withDays(all.slice(Math.max(0, i - 40), i + 1), (m) => line(m, ch.id)).join("\n"),
      agentFile: agentFile(agentId),
      memoryDir: memoryDir(agentId),
      chatRules: fill(RULES.chat, { user: USER_NAME, name: t.name, role: t.role, roster: roster(agentId), teamRules: "" }), // the team rules file is listed apart (teamRulesFile)
      teamRulesFile: TEAM_RULES_FILE,
      jobRules: jobPrompt(ch, agentId),
    });
    const title = `Feedback: ${text.replace(/\s+/g, " ").slice(0, 60)}`;
    this.startJob(ch, agentId, { title, brief: text, feedback: true }, prompt);
  }

  /** The job running now on this job's session: itself, or one that continues it (or that it continues). */
  private runningOnSession(ch: Channel, job: Job) {
    return ch.jobs.find((j) => j.sessionId === job.sessionId && j.status === "running");
  }

  /**
   * True while a permission card of this job, or of one that shares its session, has no answer. Allowing it runs the
   * session again, so continuing the job before that would put two runs on one session.
   */
  private waitsOnCard(ch: Channel, job: Job) {
    const ids = new Set(ch.jobs.filter((j) => j.sessionId === job.sessionId).map((j) => j.id));
    return (messages.get(ch.id) ?? []).some((m) => m.meta?.permission?.status === "pending" && ids.has(m.meta.permission.jobId ?? ""));
  }

  /** `prompt` is what the job is told when it differs from the brief shown on its card (feedback jobs). */
  private startJob(ch: Channel, agentId: string, input: { title: string; brief: string; done_when?: string; approved_actions?: string[]; continue_job?: string; feedback?: boolean; model?: string }, prompt?: string): string {
    if (this.out.on) return OUT_REFUSED;
    if (input.model && !JOB_MODELS.includes(input.model)) return `There's no model "${input.model}" for a job: use ${JOB_MODELS.map((m) => `"${m}"`).join(" or ")}.`;
    const prev = input.continue_job ? ch.jobs.find((j) => j.id === input.continue_job && j.agentId === agentId && j.kind === "job") : undefined;
    if (input.continue_job && !prev) return `There's no job ${input.continue_job} of yours to continue.`;
    const live = prev && this.runningOnSession(ch, prev);
    if (live) return `Job ${live.id} is still running${live === prev ? "" : " on that session"}.`;
    if (prev && this.waitsOnCard(ch, prev))
      return `Not started: job ${prev.id} has a permission card that ${USER_NAME} hasn't answered yet. Wait for that: if it's allowed, the job carries on by itself, and after either answer you can continue it.`;
    // The teammate's pick; else a continued job's own (switching makes it re-read its whole session); else the agent file's.
    const legacySmall = !input.model && prev?.size === "small";
    const model = input.model ?? prev?.model ?? (legacySmall ? undefined : jobModelOf(agentId));
    const job: Job = {
      id: `j${ch.nextJob++}`,
      kind: "job",
      agentId,
      sessionId: prev?.sessionId ?? crypto.randomUUID(),
      title: input.title.trim().slice(0, 80) || "Job",
      brief: composeBrief(input),
      status: "running",
      startedAt: Date.now(),
      cost: 0,
      allowed: [...(prev?.allowed ?? [])],
      ...(input.feedback && { feedback: true }),
      ...(legacySmall && { size: "small" as const }),
      ...(model && { model }),
      ...(prev?.baseline && { baseline: prev.baseline }),
    };
    ch.jobs.push(job);
    if (ch.jobs.length > 200) ch.jobs.splice(0, ch.jobs.length - 200);
    this.emitJob(ch, job); // before the card, so the page can draw it
    this.post(ch, { author: agentId, kind: "job", text: `started job ${job.id}: ${job.title}`, meta: { jobId: job.id, ...this.answering(ch.id, agentId) } });
    // A new job also gets the channel's context, built here; a resumed one already has it in its session.
    this.runJob(ch, job, prompt ?? (prev ? job.brief : `${job.brief}\n\n${this.contextPack(ch, job)}`), !!prev);
    return `Started job ${job.id}. Its report comes back to you here when it finishes.`;
  }

  /** What a job can't get from the chat: where it is, its ClickUp task, the recent files, and a transcript to read if the brief falls short. */
  private contextPack(ch: Channel, job: Job): string {
    const all = messages.get(ch.id) ?? [];
    const out = [`Context: this job was started from ${placeOf(ch)}.`];
    if (ch.task) out.push(`ClickUp task: ${ch.task.id} ${ch.task.url}`);
    const files = all.slice(-30).flatMap((m) => (m.meta?.files ?? []).map((f) => attachmentPath(ch.id, f)));
    if (files.length) out.push(`Files attached in the channel's recent messages:\n${files.map((f) => `- ${f}`).join("\n")}`);
    const path = join(DATA, "transcripts", `${ch.id}-${job.id}.txt`);
    try {
      mkdirSync(join(DATA, "transcripts"), { recursive: true });
      writeFileSync(path, all.slice(-100).map((m) => line(m, ch.id)).join("\n") + "\n");
      out.push(`The channel's last 100 lines are in ${path}; read it only if the brief leaves something unclear.`);
    } catch {}
    return out.join("\n");
  }

  /**
   * `fresh`: when resuming, what to start over with if the job's session never got saved. `carried`: the unread
   * messages that are in the prompt; they count as read once the job has read that. `allow`: what you just allowed.
   */
  private runJob(ch: Channel, job: Job, prompt: string, resume: boolean, fresh?: string, carried: JobMessage[] = [], allow: string[] = []) {
    // Every way to run a job ends here, so nothing starts while you're heading out.
    if (this.out.on && !this.resuming) return this.parkJob(ch, job, allow);
    const key = `${ch.id}:${job.id}`;
    Object.assign(job, { status: "running", activity: "starting", endedAt: undefined, unreadPrompt: prompt });
    job.permissionMode = permissionModeOf(ch);
    saveChannels();
    this.emitJob(ch, job);

    const markRead = (list: JobMessage[]) => {
      if (!list.length) return;
      for (const m of list) m.read = true;
      saveChannels();
      this.emitJob(ch, job);
    };
    const run = runAgent({
      agentId: job.agentId,
      cwd: ch.cwd,
      prompt,
      sessionId: job.sessionId,
      resume,
      title: jobTitle(ch, job.agentId, job.title),
      allowedTools: [...ch.allowedTools, ...job.allowed],
      permissionMode: CLAUDE_PERMISSION_MODE[job.permissionMode],
      systemPrompt: jobPrompt(ch, job.agentId),
      compact: teammate(job.agentId)?.jobCompact,
      ...(job.size === "small" ? SMALL_JOB : job.model ? { model: job.model } : {}),
      onActivity: (s) => {
        job.activity = s;
        this.emitJob(ch, job);
        this.keepStep(job);
      },
      onText: (t) => {
        job.lastText = t;
        this.logStep(job, `said: ${t}`);
      },
      onTool: (name, input) => this.logStep(job, `ran ${name.replace(/^mcp__.*?__/, "")}: ${JSON.stringify(input)}`),
      onToolResult: (text, isError) => this.logStep(job, `${isError ? "error" : "result"}: ${text}`),
      onMessageRead: (id) => {
        const out = this.outJobs.get(job);
        if (out?.asked === id) out.read = true;
        markRead((job.messages ?? []).filter((m) => m.id === id));
      },
      onPromptRead: () => {
        delete job.unreadPrompt;
        saveChannels();
        markRead(carried);
      },
      onStuck: (pids) => this.sayStuck(ch, `${nameOf(job.agentId)}'s job ${job.id}`, "stop the job", pids),
      stuckAfter: this.stuckAfter,
      onAnswered: (leftRunning, closesAt) => {
        if (leftRunning) this.answered.set(job, { at: Date.now(), closesAt: closesAt ?? Date.now(), leftRunning });
        else this.answered.delete(job);
        job.activity = leftRunning ? `done; ${leftRunning.length ? `still running: ${leftRunning.join(", ")}` : "closing"}` : "back at work";
        this.emitJob(ch, job);
        const out = this.outJobs.get(job);
        if (!out) return;
        const over = this.isOver(job);
        Object.assign(out.item, { over, left: over ? this.leftOpen(job) : undefined });
        if (this.out.items.includes(out.item)) this.saveOut();
        if (leftRunning) this.closeAnswered(ch, job); // no waiting for what it left running
      },
    });
    this.jobRuns.set(key, run);

    // While it runs, the job reports in every few minutes, under its teammate's name.
    const ticker = setInterval(() => void this.postJobStatus(ch, job).catch((e) => console.error("Job status update failed:", e)), STATUS_EVERY_MS);

    run.done
      .catch((e): RunResult => ({ text: String(e), sessionId: job.sessionId, isError: true, denials: [] }))
      .then((r) => {
        recordResult("job", r, { agentId: job.agentId, channelId: ch.id, jobId: job.id, ms: Date.now() - job.startedAt });
        clearInterval(ticker);
        if (this.closing) return; // cut off by an update: the next build resumes it
        this.jobRuns.delete(key);
        this.answered.delete(job);
        const stopped = this.stopping.delete(key);
        const out = this.outJobs.get(job);
        this.outJobs.delete(job);
        const goOn = this.goOn.delete(job);
        const saved = savedReport(r.text, r.last);
        const neverSaved = fresh !== undefined && r.isError && /no conversation found/i.test(r.text);
        // Stopped where it was. One that had given its answer, and wasn't at work again, has lost nothing.
        const cutShort = !!out?.cut && !(r.answered && !r.cutOff);
        // What you allowed while it ran, or denied then or before: it may have been refused that again. No new card then.
        // Allow covers the whole rule, but a rule can be just the tool's name, so a denial only counts for the same request.
        // What you denied holds for the run that follows an Allow too.
        const more = job.allowedMeanwhile ?? [];
        const denied = job.denied ?? [];
        const denials = r.denials.filter((d) => !more.includes(d.rule) && !denied.some((x) => x.rule === d.rule && x.summary === d.summary));
        const cut = r.cutOff;
        // It had answered, and only a background task's wake failed after that: it's still done, and the report says so.
        const wakeFailed = !!cut && !stopped && !cut.prompt && !cut.messages.length && !!r.text;
        const failed = r.isError || (!!cut && !wakeFailed);
        // It stopped because you're heading out, and there's more to do. Not one that ended or failed by itself, or that you stopped.
        if (out && !stopped && (cutShort || neverSaved || more.length || (!failed && out.read && !saved.finished))) {
          const allow = [...(out.item.allow ?? []), ...more];
          delete job.allowedMeanwhile;
          const step = this.lastStep(job);
          Object.assign(job, { status: "stopped", activity: undefined, endedAt: Date.now(), cost: job.cost + (r.cost ?? 0) });
          job.baseline ??= r.firstInput;
          const reported = !cutShort && !neverSaved && !r.isError && !!saved.report;
          job.report = reported ? saved.report : `**Not finished:** the job was stopped because Harmonia was about to close. Its last known step: ${step}${r.answered ? `\n\nWhat it had answered before that:\n\n${r.text}` : ""}`;
          this.jobLogs.delete(job);
          saveChannels();
          this.emitJob(ch, job);
          this.postCards(ch, job, denials); // answered now or later, it goes on with that
          if (goOn) return this.pickUpJob(ch, job, BACK_PROMPT, allow);
          if (allow.length) out.item.allow = allow;
          out.item.needs = this.pendingRules(ch, job.id);
          out.item.silent = !reported || undefined;
          return this.settle(out.item, cutShort ? "cut" : "paused", reported ? saved.report : step);
        }
        this.jobLogs.delete(job);
        // Cut off before Claude Code saved its session: start it again from its brief.
        if (!stopped && neverSaved) {
          job.cost += r.cost ?? 0;
          const told = this.startOver(job);
          this.runJob(ch, job, fresh, false, undefined, carried);
          job.unreadPrompt = told; // the messages are kept apart, as in pickUpJob
          return;
        }
        job.cost += r.cost ?? 0;
        job.baseline ??= r.firstInput;
        job.activity = undefined;
        job.endedAt = Date.now();
        const quoted = (list: JobMessage[]) => list.map((m) => `"${clip(m.text, 500)}"`).join(", ");
        let text = out?.read ? saved.report : r.text;
        if (wakeFailed) {
          text = `**Note:** after the answer below, a background task woke the job, and that turn failed: ${[...cut.errors, ...(cut.exit === undefined ? [] : [cut.exit])].join("\n")}\n\n${r.text}`;
        } else if (cut) {
          // First, so it isn't what gets cut from a long report in the chat.
          const unfinished = (job.messages ?? []).filter((m) => cut.messages.includes(m.id));
          const parts = [
            ...(cut.prompt ? ["its brief"] : []),
            ...(unfinished.length ? [`${unfinished.length === 1 ? "this message" : "these messages"}: ${quoted(unfinished)}`] : []),
          ];
          const when = parts.length ? `before it finished with ${parts.join(" and ")}` : "in a later turn";
          const errors = [...cut.errors, ...(cut.exit === undefined || stopped ? [] : [cut.exit])]; // stopped, the exit is no error
          text = [
            `**Not finished:** the job ${stopped ? "was stopped" : "failed"} ${when}.${r.text ? " What it did answer is below." : ""}${errors.map((e) => `\nThe error: ${e}`).join("")}`,
            ...(r.text ? [r.text] : []),
          ].join("\n\n");
        }
        job.report = r.leftRunning
          ? `${text}\n\n_Harmonia closed this job ${Math.round((r.closedAfter ?? 0) / 60_000)} min after this report, because something it started was still running: ${r.leftRunning.join(", ")}. It's stopped now._`
          : text;
        delete job.allowedMeanwhile;
        if (!more.length || stopped) delete job.denied;
        // Stopped after it had answered, and not in another turn: it was done, only waiting on something it left running.
        // No Allow cards then, either: allowing one would start again a job you've just stopped.
        job.status = stopped ? (r.answered && !cut ? "done" : "stopped") : failed ? "failed" : denials.length ? "blocked" : "done";
        saveChannels();
        this.emitJob(ch, job);

        if (!stopped) this.postCards(ch, job, denials);
        const left = !stopped && job.status === "done" ? out?.item.left : undefined;
        const missed = (job.messages ?? []).filter((m) => !m.read);
        if (missed.length)
          this.queueEvent(ch, job.agentId, `Job ${job.id} "${job.title}" ended before it read ${missed.length === 1 ? "your message" : "your messages"}: ${quoted(missed)}. If it still matters, use start_job with continue_job "${job.id}".`);
        if (job.status === "done" || job.status === "failed" || (cut && stopped)) {
          const how = job.status === "done" ? "finished" : job.status === "failed" ? "failed" : "was stopped";
          const again = more.length && !stopped ? ` ${USER_NAME} allowed ${more.join(", ")} meanwhile, so it's running again, and another report follows.` : "";
          this.queueEvent(ch, job.agentId, `Your job ${job.id} "${job.title}" ${how}.${this.leftNote(left)}${again} Its report:\n${reportInChat(text, job.id)}`);
          if (!this.out.on) this.wake(ch, job.agentId);
        }
        this.landed((i) => i.jobId === job.id && i.channelId === ch.id);
        if (this.out.on && out) {
          out.item.needs = job.status === "blocked" ? this.pendingRules(ch, job.id) : undefined;
          out.item.left = left;
          out.item.events = this.takeEvents(ch, job.agentId); // its report to the chat side waits in the list
          this.settle(out.item, job.status === "blocked" ? "card" : job.status === "failed" ? "failed" : "done", stopped && job.status !== "done" ? STOPPED_BY_YOU : text.trim() || noWords(!!out.read && saved.finished));
        }
        if (more.length && stopped)
          this.queueEvent(ch, job.agentId, `${USER_NAME} allowed ${more.join(", ")} before job ${job.id} "${job.title}" was stopped, so it hasn't used that. The approval holds if you continue the job.`);
        else if (more.length) this.runJob(ch, job, allowedPrompt(more), true);
      });
  }

  /** A run that can't start, because an old one may still be at work on its session: said once in a chat, with what you can do. */
  private sayStuck(ch: Channel, who: string, stop: string, pids: number[]) {
    const key = `${ch.id}:${pids}`;
    if (!pids.length || this.stuckSaid.has(key)) return;
    this.stuckSaid.add(key);
    const one = pids.length === 1;
    this.post(ch, {
      author: "system",
      meta: { via: "slack" }, // app only, like the restart note: nobody in a linked Slack conversation can do anything about it
      text:
        `${who} can't start yet. A run from before Harmonia closed (process ${pids.join(", ")}) may still be at work on the same session, and Harmonia couldn't stop it or tell for sure what it is. ` +
        `If ${one ? "that process is" : "those processes are"} \`claude\`, quit ${one ? "it" : "them"} in Activity Monitor, or run \`kill ${pids.join(" ")}\` in Terminal: this goes on by itself then. Or ${stop}.`,
    });
  }
  private stuckSaid = new Set<string>();
  private stuckAfter = 60_000;

  /** An Allow / Deny card for each thing the job was refused, unless one for the same request still waits. */
  private postCards(ch: Channel, job: Job, denials: RunResult["denials"]) {
    for (const d of denials) {
      const waits = messages.get(ch.id)?.some((m) => {
        const q = m.meta?.permission;
        return q?.jobId === job.id && q.rule === d.rule && q.summary === d.summary && q.status === "pending";
      });
      if (waits) continue;
      this.post(ch, {
        author: job.agentId,
        kind: "permission",
        text: "",
        meta: { permission: { agentId: job.agentId, jobId: job.id, tool: d.tool, rule: d.rule, summary: d.summary, covers: allowCovers(d.tool, d.rule, ch), status: "pending" } },
      });
    }
  }

  /** Recent steps of each running job (narration, tool calls, results), for its status updates. */
  private jobLogs = new Map<Job, string[]>();
  private summarizing = new Set<Job>();
  /** Running jobs that have answered and stay open only for background tasks they left running. */
  private answered = new Map<Job, { at: number; closesAt: number; leftRunning: string[]; noted?: boolean }>();

  private logStep(job: Job, step: string) {
    const log = this.jobLogs.get(job) ?? [];
    const flat = step.replace(/\s+/g, " ").trim();
    log.push(flat.length > 600 ? flat.slice(0, 599) + "…" : flat);
    if (log.length > 60) log.splice(0, log.length - 60);
    this.jobLogs.set(job, log);
    this.keepStep(job);
  }

  /**
   * Every few minutes a running job reports in under its teammate's name: what's happening and what it's waiting for.
   * A one-shot Haiku call reads the job's recent steps and writes it; the chat session isn't involved.
   */
  private async postJobStatus(ch: Channel, job: Job) {
    // Asked to stop for "Heading out", it has said so: "ETA 15 min" after that reads as if it weren't stopping.
    const quiet = () => job.status !== "running" || this.outJobs.has(job);
    if (quiet() || ch.status === "archived" || this.summarizing.has(job)) return;
    const waiting = this.answered.get(job);
    if (waiting) {
      // It's done, so its last steps would only repeat themselves: say once what holds it open.
      if (waiting.noted) return;
      waiting.noted = true;
      const what = waiting.leftRunning.length ? waiting.leftRunning.join(", ") : "a background process";
      const text =
        `⏳ **${job.id}** · ${job.title} · ${Math.round((Date.now() - job.startedAt) / 60_000)} min\n` +
        `I finished at ${time(waiting.at)}, and my report comes when the job closes. It's still open because something I ` +
        `started is still running (${what}). If it still is at ${time(waiting.closesAt)}, Harmonia stops it and closes the job.`;
      this.post(ch, { author: job.agentId, kind: "status", text, meta: { jobId: job.id } });
      return;
    }
    this.summarizing.add(job);
    try {
      const now = Date.now();
      const minutes = Math.round((now - job.startedAt) / 60_000);
      const t = teammate(job.agentId)!;
      // Its earlier updates, with the ETA each gave: an ETA overrun by a clear margin means something may be wrong.
      const earlier = (messages.get(ch.id) ?? [])
        .filter((m) => m.kind === "status" && m.author === job.agentId && m.meta?.jobId === job.id && m.ts >= job.startedAt)
        .map((m) => ({ ts: m.ts, text: m.text.split("\n").slice(1).join("\n").trim(), ...readEta(m.text) }));
      const warning = etaWarning(earlier, job.startedAt, now);
      const { system, prompt } = statusPrompt({ ch, job, t, now, minutes, earlier, warning, steps: this.jobLogs.get(job) });
      let summary = await quickAnswer(system, prompt, ch.cwd, { agentId: job.agentId, channelId: ch.id, jobId: job.id });
      if (quiet()) return; // it finished meanwhile; its report says the rest
      if (!summary) {
        // No summary (the call failed): fall back to the job's own latest words and current step.
        const said = (job.lastText ?? "").replace(/\s+/g, " ").trim();
        summary = [
          warning && `${warning.lead}.`,
          said && `> ${said.length > 300 ? said.slice(0, 299) + "…" : said}`,
          job.activity && `Now: \`${job.activity.replace(/`/g, "'")}\``,
        ]
          .filter(Boolean)
          .join("\n");
      }
      this.post(ch, { author: job.agentId, kind: "status", text: `⏳ **${job.id}** · ${job.title} · ${minutes} min\n${summary}`, meta: { jobId: job.id } });
    } finally {
      this.summarizing.delete(job);
    }
  }

  findJob(ch: Channel, jobId: string) {
    return ch.jobs.find((j) => j.id === jobId);
  }
}

export const allChannels = () => [...channels.values()].sort((a, b) => a.createdAt - b.createdAt);
