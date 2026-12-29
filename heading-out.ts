import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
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
  agentId: string; // "" for a message nobody has been picked for yet
  kind: "job" | "reply" | "waiting" | "message"; // waiting: messages or a report the teammate hadn't got to. message: Mozart hadn't picked who gets it
  what: string;
  /** Where it was: the job's own report, or its last known step. */
  where: string;
  /** saving: asked to stop. paused: it did. cut: it didn't in time. done, failed: ended by itself. card: waits for your OK. */
  state: "saving" | "paused" | "cut" | "done" | "failed" | "card";
  jobId?: string;
  allow?: string[]; // what you allowed meanwhile: the job goes on with it
  seen?: number; // a reply: what the teammate had read before it, to read again
  answers?: string; // the message the reply answers
  events?: string[]; // notes the teammate hasn't read (Team.events)
  refused?: string[]; // jobs a reply wanted to start
  over?: boolean; // a job still open when it was listed, but with nothing left to do: it never goes on
  left?: string[]; // a job that had answered: what it had left running. Nobody can tell whether it was waiting for that, so you say
  carryOn?: boolean; // and you said it goes on
  follow?: string; // the message Mozart picks someone for once you're back
  route?: Route; // what it needs to know for that
  needs?: string[]; // the rules its open cards ask for
  resumed?: boolean; // picked up, so it isn't again. A crash before it got going takes that back (readHeadingOut)
  again?: boolean; // that happened: what its teammate had read by then is new again
  told?: boolean; // a job whose teammate said in its chat that it's closing: it says there when it's closed, too
  silent?: boolean; // a job that stopped without a report: `where` is only its last known step
};

/** What a message of yours says about who it's for (Team.coordinate). */
export type Route = { waitingOn?: string; addressed?: string[]; asked?: string[] };

/**
 * `damaged`: the list, or part of it, couldn't be read when Harmonia opened, and this is the name of the copy that was kept.
 * `going`: just resumed, with the mode off again. If Harmonia is killed before they got going, they're the list again.
 * `tell`: the chat that hears when everything is closed, until it has.
 */
export type HeadingOut = { on: boolean; since?: number; items: StoppedItem[]; sendTo?: string; damaged?: string; going?: StoppedItem[]; tell?: string };
/** What the page gets: the list without the bookkeeping. `unsaved`: it isn't on disk, so closing now would lose it. */
export type HeadingOutView = { on: boolean; sendTo: string; unsaved?: boolean; damaged?: string; items: (Pick<StoppedItem, "id" | "channelId" | "chat" | "agentId" | "kind" | "what" | "where" | "state" | "jobId" | "resumed" | "carryOn"> & { unsure?: boolean })[] };

export const HEADING_OUT_FILE = join(DATA, "heading-out.json");

const KINDS = ["job", "reply", "waiting", "message"];
const texts = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === "string"));
/** An item the app can work with. Anything else in the file is left out, whatever wrote it. */
const validItem = (i: any): i is StoppedItem =>
  !!i && typeof i === "object" && ["id", "channelId", "chat", "agentId", "what", "where"].every((k) => typeof i[k] === "string") &&
  KINDS.includes(i.kind) && Object.hasOwn(STATE_WORDS, i.state) && (i.kind !== "job" || typeof i.jobId === "string") &&
  [i.allow, i.events, i.refused, i.needs, i.left, i.route?.addressed, i.route?.asked].every(texts);

/** Never throws: a bad list mustn't keep Harmonia from opening. */
export function readHeadingOut(): HeadingOut {
  if (!existsSync(HEADING_OUT_FILE)) return { on: false, items: [] };
  let h: any;
  let bad: unknown;
  try {
    h = JSON.parse(readFileSync(HEADING_OUT_FILE, "utf8"));
    if (!Array.isArray(h?.items)) bad = "it has no list";
  } catch (e) {
    bad = e;
  }
  const listed: unknown[] = [h?.items, h?.going].flatMap((l) => (Array.isArray(l) ? l : []));
  const items = listed.filter(validItem);
  if (!bad && items.length < listed.length) bad = `${listed.length - items.length} of its ${listed.length} lines make no sense`;
  // Killed halfway through "Resume everything", or right after: what it had picked up died with it, so it's offered again.
  for (const i of items) if (i.resumed) Object.assign(i, { resumed: undefined, again: true });
  const out: HeadingOut = {
    on: h?.on === true || items.length > 0,
    items,
    ...(typeof h?.sendTo === "string" && { sendTo: h.sendTo }),
    ...(typeof h?.damaged === "string" && { damaged: h.damaged }),
    ...(h?.on === true && typeof h.tell === "string" && { tell: h.tell }),
    since: h?.on === true && typeof h.since === "number" ? h.since : Date.now(),
  };
  if (!bad) return out;
  console.error(`[heading-out] ${HEADING_OUT_FILE} is damaged:`, bad);
  const copy = `${HEADING_OUT_FILE}.corrupt-${Date.now()}`;
  let kept = HEADING_OUT_FILE;
  try {
    renameSync(HEADING_OUT_FILE, copy);
    kept = copy;
  } catch {}
  // On, so you see it: off and empty would look as if nothing had been waiting.
  Object.assign(out, { on: true, damaged: basename(kept) });
  if (kept === copy) writeHeadingOut(out);
  return out;
}

/** Right away, not queued like store.ts's saves: the Mac may be going down. False when it isn't on disk. */
export function writeHeadingOut(h: HeadingOut): boolean {
  try {
    writeFileSync(`${HEADING_OUT_FILE}.tmp`, JSON.stringify(h, null, 1));
    renameSync(`${HEADING_OUT_FILE}.tmp`, HEADING_OUT_FILE);
    return true;
  } catch (e) {
    console.error("[heading-out] saving the list failed:", e);
    if (h.on) return false;
    // It's off, but the old file still says on, and would bring the list back at the next start. Deleting works on a full disk too.
    try {
      rmSync(HEADING_OUT_FILE, { force: true });
      return true;
    } catch {
      return false;
    }
  }
}

/** Who gets the list: your last pick, else Emily, else the first teammate. */
export const sendToDefault = (h: HeadingOut) => (h.sendTo && teammate(h.sendTo) ? h.sendTo : teammate("emily") ? "emily" : (ROSTER[0]?.id ?? ""));

/** A job that had answered, with something it started still running: a dev server, or tests it wanted to look at. */
export const unsure = (i: StoppedItem) => i.state === "done" && !!i.left?.length;

/** Where it was, after what it still needs from you: that changes with each card you answer. */
const whereOf = (i: StoppedItem) =>
  i.needs?.length ? `Needs your OK for ${i.needs.join(", ")}: the card is in its chat.\n${i.where}` : unsure(i) ? `Still running when it was stopped: ${i.left!.join(", ")}.\n${i.where}` : i.where;

export const headingOutView = (h: HeadingOut, unsaved = false): HeadingOutView => ({
  on: h.on,
  sendTo: sendToDefault(h),
  ...(unsaved && { unsaved }),
  ...(h.damaged && { damaged: h.damaged }),
  items: h.items.map((i) => {
    const { id, channelId, chat, agentId, kind, what, state, jobId, resumed, carryOn } = i;
    return { id, channelId, chat, agentId, kind, what, where: whereOf(i), state, jobId, resumed, ...(unsure(i) && { unsure: true, carryOn }) };
  }),
});

/** Why something wasn't started: for a teammate's tool, the page and Slack alike. */
export const OUT_REFUSED = `Nothing was started: ${USER_NAME} is heading out and Harmonia is about to close. It can start once "Heading out" is off.`;

/** In every turn's prompt while it's on (the system prompt stays the same, so its cache holds). */
export const OUT_NOTE = `${USER_NAME} is heading out and Harmonia is about to close: you have no time to work on anything. Answer briefly and start nothing.`;

/** To a running job. */
export const SAVE_PROMPT =
  `[From Harmonia] ${USER_NAME} is heading out, and this computer is about to sleep or shut down. Stop at the next safe point, within a few minutes: start nothing new, leave your files on disk as they are, and stop what you left running. ` +
  `Then end with a short report. Start it with PAUSED, or with FINISHED if nothing is left. Then a line "Done: …" and a line "Left: …", a short sentence each, then the details, with anything half done and where. ` +
  `This approves nothing: don't commit, push, send or do anything else new. You'll be continued from here later.`;

/** To a teammate with something waiting, once you're back. */
export const BACK_NOTE = `${USER_NAME} is back, and you have time to work again. What came in here before Harmonia closed is yours to pick up now.`;

export const BACK_PROMPT = `${USER_NAME} is back. You were stopped because Harmonia was about to close. Continue the job from where you stopped. Check what's already done (files, commands, anything you sent) before you redo any of it.`;

/**
 * The report's own word on whether work is left (SAVE_PROMPT asks for it), and the report without it. `last`: the run's
 * last answer, when `text` has earlier ones before it. Only a word that answer starts with counts: further down,
 * "FINISHED" can be a heading over part of the work. No word means there may be work left.
 */
export function savedReport(text: string, last = text): { finished: boolean; report: string } {
  const mark = last.match(/^[*_# \t\n]*(PAUSED|FINISHED)\b[.:,]*[*_]*[ \t:.,–—-]*/);
  const at = text.lastIndexOf(last);
  if (!mark || at < 0) return { finished: false, report: text };
  return { finished: mark[1] === "FINISHED", report: (text.slice(0, at) + last.slice(mark[0].length)).trim() };
}

/** A job that "Resume everything" continues. The others ended, or wait for your OK. */
export const goesOn = (i: StoppedItem) => (!i.over && (i.state === "saving" || i.state === "paused" || i.state === "cut")) || (unsure(i) && !!i.carryOn);

/** Still worth something to someone: not picked up yet, and not simply over. */
export const isOpen = (i: StoppedItem) => !i.resumed && (i.state !== "done" || !!i.events?.length || !!i.follow);

const STATE_WORDS: Record<StoppedItem["state"], string> = {
  saving: "stopping",
  paused: "stopped",
  cut: "stopped before it reported, last known step",
  done: "ended by itself, not passed on yet",
  failed: "failed",
  card: `waits for ${USER_NAME}'s OK`,
};

/** The list as a message for the teammate you picked. */
export function listMessage(items: StoppedItem[]): string {
  const rows = items.map((i) => {
    const allowed = i.allow?.length ? ` ${USER_NAME} allowed ${i.allow.join(", ")} meanwhile.` : "";
    return `- **${i.chat}** · ${i.agentId ? nameOf(i.agentId) : "nobody yet"} · ${i.what} (${unsure(i) ? "may not be finished" : STATE_WORDS[i.state]})${allowed}\n  ${clip(whereOf(i).replace(/\s+/g, " ").trim(), 600)}`;
  });
  return `${USER_NAME} is back. This stopped when Harmonia closed, and nothing here has been resumed:\n\n${rows.join("\n")}\n\nGo over it with ${USER_NAME}: what to pick up, and what can wait. Each job is continued by its own teammate, in its own chat.`;
}

/** `where` of what you stopped yourself. */
export const STOPPED_BY_YOU = "You stopped it.";

const jobName = (i: StoppedItem) => `**${i.jobId}** (${i.what.replace(/^Job \S+: /, "")})`;

/** What a teammate says in a chat when its jobs there are asked to stop. */
export const closingText = (jobs: StoppedItem[]) =>
  jobs.length === 1 ? `Closing ${jobName(jobs[0])}, saving where I am.` : `Closing ${jobs.length} jobs, saving where I am:\n${jobs.map((i) => `- ${jobName(i)}`).join("\n")}`;

const flat = (s: string, n: number) => {
  const one = s.replace(/\s*\n[ \t]*[-*•][ \t]+/g, "; ").replace(/\s+/g, " ").replace(/^(?:;|[-*•])\s+/, "").trim();
  return one.length > n ? `${one.slice(0, n - 1).trimEnd()}…` : one;
};

/**
 * What's done and what's left, from the lines SAVE_PROMPT asks for. A report without them is cut short instead: the full
 * one is on the job's card and in the list.
 */
export function shortReport(report: string): string {
  // From the label to the next one, or to an empty line that has something before it.
  const part = (label: string) => report.match(new RegExp(`^[*_#> \\t-]*${label}\\b[*_]*:[*_]*\\s*(\\S[^]*?)(?=\\n[*_#> \\t-]*(?:Done|Left)\\b[*_]*:|\\n\\s*\\n|$(?![^]))`, "im"))?.[1];
  const done = part("Done");
  const left = part("Left");
  if (!done && !left) return flat(report, 500);
  return [done && `Done: ${flat(done, 300)}`, left && `Left: ${flat(left, 300)}`].filter(Boolean).join("\n");
}

/** What it says once they're closed: what's done and left, or plainly that it doesn't know. */
export const closedText = (jobs: StoppedItem[]) => jobs.map(closedJob).join("\n\n");

const lastStep = (i: StoppedItem) => flat(i.where.replace(/^Last seen: /, ""), 300);

function closedJob(i: StoppedItem): string {
  const name = jobName(i);
  if (i.state === "cut") return `${name} didn't stop in time, so it was closed where it was, without a report. The last step I know of: ${lastStep(i)}`;
  if (i.silent) return `${name} is closed, but it left no report. The last step I know of: ${lastStep(i)}`;
  if (i.state === "failed") return `${name} failed before it could stop: ${flat(i.where, 300)}`;
  if (i.where === STOPPED_BY_YOU) return `${name} is closed: you stopped it.`;
  const how = unsure(i)
    ? `is closed, but may not be finished: ${i.left!.join(", ")} was still running.`
    : i.state === "card"
      ? `is closed. It needs your OK for ${i.needs?.join(", ") || "something"}: the card is in this chat.`
      : i.state === "done"
        ? "is closed, and had ended by itself."
        : "is closed.";
  return `${name} ${how}\n${shortReport(i.where)}`;
}

/** Once, when everything has stopped and the list is on disk. A reply that was cut off is only named here. */
export function allClosedText(items: StoppedItem[]): string {
  const cut = items.filter((i) => i.kind === "reply" && i.state === "cut").map((i) => `${nameOf(i.agentId)}'s reply in ${i.chat}`);
  return `Everything is closed and saved. It's safe to close Harmonia.${cut.length ? ` Cut off before the end: ${cut.join(", ")}.` : ""}`;
}
