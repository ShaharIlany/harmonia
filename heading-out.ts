import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./paths";
import { ROSTER, USER_NAME, nameOf, teammate } from "./roster";
import { clip } from "./lines";

/**
 * "Heading out": you're about to put this Mac to sleep or shut it down, so everything stops at a safe point and waits in
 * a list until you're back (Team.headOut). The list has its own file, not resume.json: that one is dropped when it's an
 * hour old, and this one has to survive days.
 */

/** How long jobs and replies get to stop by themselves before they're stopped where they are. */
export const SAVE_WITHIN = 5 * 60_000;

export type StoppedItem = {
  id: string;
  channelId: string;
  chat: string; // the chat's name when it stopped, for a chat that's gone since
  agentId: string;
  kind: "job" | "reply" | "waiting"; // waiting: messages or a report the teammate hadn't got to
  what: string;
  /** Where it was: the job's own report, or its last known step. */
  where: string;
  /** saving: asked to stop. paused: it did. cut: it didn't in time. done: ended by itself. card: waits for your OK. */
  state: "saving" | "paused" | "cut" | "done" | "card";
  jobId?: string;
  allow?: string[]; // what you allowed meanwhile: the job goes on with it
  seen?: number; // a reply: what the teammate had read before it, to read again
  answers?: string; // the message the reply answers
  events?: string[]; // notes the teammate hasn't read (Team.events)
  refused?: string[]; // jobs a reply wanted to start
  /** Written before it's picked up, so a crash halfway through "Resume everything" never picks it up twice. */
  resumed?: boolean;
};

export type HeadingOut = { on: boolean; since?: number; items: StoppedItem[]; sendTo?: string };
/** What the page gets: the list without the bookkeeping. */
export type HeadingOutView = { on: boolean; sendTo: string; items: Pick<StoppedItem, "id" | "channelId" | "chat" | "agentId" | "kind" | "what" | "where" | "state" | "jobId" | "resumed">[] };

export const HEADING_OUT_FILE = join(DATA, "heading-out.json");

export function readHeadingOut(): HeadingOut {
  if (!existsSync(HEADING_OUT_FILE)) return { on: false, items: [] };
  try {
    const h = JSON.parse(readFileSync(HEADING_OUT_FILE, "utf8"));
    return { ...h, on: h.on === true, items: Array.isArray(h.items) ? h.items : [] };
  } catch (e) {
    console.error(`[heading-out] ${HEADING_OUT_FILE} is damaged:`, e);
    try {
      renameSync(HEADING_OUT_FILE, `${HEADING_OUT_FILE}.corrupt-${Date.now()}`);
    } catch {}
    return { on: false, items: [] };
  }
}

/** Right away, not queued like store.ts's saves: the Mac may be going down. */
export function writeHeadingOut(h: HeadingOut) {
  try {
    writeFileSync(`${HEADING_OUT_FILE}.tmp`, JSON.stringify(h, null, 1));
    renameSync(`${HEADING_OUT_FILE}.tmp`, HEADING_OUT_FILE);
  } catch (e) {
    console.error("[heading-out] saving the list failed:", e);
  }
}

/** Who gets the list: your last pick, else Emily, else the first teammate. */
export const sendToDefault = (h: HeadingOut) => (h.sendTo && teammate(h.sendTo) ? h.sendTo : teammate("emily") ? "emily" : (ROSTER[0]?.id ?? ""));

export const headingOutView = (h: HeadingOut): HeadingOutView => ({
  on: h.on,
  sendTo: sendToDefault(h),
  items: h.items.map(({ id, channelId, chat, agentId, kind, what, where, state, jobId, resumed }) => ({ id, channelId, chat, agentId, kind, what, where, state, jobId, resumed })),
});

/** Why something wasn't started: for a teammate's tool, the page and Slack alike. */
export const OUT_REFUSED = `Nothing was started: ${USER_NAME} is heading out and Harmonia is about to close. It can start once "Heading out" is off.`;

/** In every turn's prompt while it's on (the system prompt stays the same, so its cache holds). */
export const OUT_NOTE = `${USER_NAME} is heading out and Harmonia is about to close: you have no time to work on anything. Answer briefly and start nothing.`;

/** To a running job. */
export const SAVE_PROMPT =
  `[From Harmonia] ${USER_NAME} is heading out, and this computer is about to sleep or shut down. Stop at the next safe point, within a few minutes: start nothing new, leave your files on disk as they are, and stop what you left running. ` +
  `Then end with a short report: what's done, what's left, and anything half done and where. Start it with PAUSED, or with FINISHED if nothing is left. ` +
  `This approves nothing: don't commit, push, send or do anything else new. You'll be continued from here later.`;

export const BACK_PROMPT = `${USER_NAME} is back. You were stopped because Harmonia was about to close. Continue the job from where you stopped. Check what's already done (files, commands, anything you sent) before you redo any of it.`;

/** The report's own word on whether work is left (SAVE_PROMPT asks for it), and the report without it. */
export function savedReport(text: string): { finished: boolean; report: string } {
  const mark = [...text.matchAll(/^[*_# \t]*(PAUSED|FINISHED)\b[.:,]*[*_]*[ \t:.,–—-]*/gm)].at(-1);
  if (!mark) return { finished: false, report: text };
  return { finished: mark[1] === "FINISHED", report: (text.slice(0, mark.index) + text.slice(mark.index + mark[0].length)).trim() };
}

/** Still worth something to someone: not picked up yet, and not simply over. */
export const isOpen = (i: StoppedItem) => !i.resumed && (i.state !== "done" || !!i.events?.length);

const STATE_WORDS: Record<StoppedItem["state"], string> = {
  saving: "stopping",
  paused: "stopped",
  cut: "stopped before it reported, last known step",
  done: "ended by itself, report not passed on yet",
  card: `waits for ${USER_NAME}'s OK`,
};

/** The list as a message for the teammate you picked. */
export function listMessage(items: StoppedItem[]): string {
  const rows = items.map((i) => {
    const allowed = i.allow?.length ? ` ${USER_NAME} allowed ${i.allow.join(", ")} meanwhile.` : "";
    return `- **${i.chat}** · ${nameOf(i.agentId)} · ${i.what} (${STATE_WORDS[i.state]})${allowed}\n  ${clip(i.where.replace(/\s+/g, " ").trim(), 600)}`;
  });
  return `${USER_NAME} is back. This stopped when Harmonia closed, and nothing here has been resumed:\n\n${rows.join("\n")}\n\nGo over it with ${USER_NAME}: what to pick up, and what can wait. Each job is continued by its own teammate, in its own chat.`;
}
