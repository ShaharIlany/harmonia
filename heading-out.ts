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
  why?: "time" | "sent" | "closed"; // cut: the time ran out, you sent the list, or Harmonia closed
  said?: string; // the job's latest words when `where` was written, to tell whether it has said more since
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
export type HeadingOutView = { on: boolean; sendTo: string; unsaved?: boolean; damaged?: string; items: (Pick<StoppedItem, "id" | "channelId" | "chat" | "agentId" | "kind" | "what" | "where" | "state" | "jobId" | "resumed" | "carryOn"> & { unsure?: boolean; lost?: boolean })[] };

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

/** `where` of what you stopped yourself. */
export const STOPPED_BY_YOU = "You stopped it.";

/** `where` of a job whose last answer was empty, or only the word FINISHED. */
export const noWords = (finished: boolean) => (finished ? "It said it's finished, and nothing more." : "It ended without saying anything.");

/** It has no report of its own to go by. The bar and the last message both count these, so they say the same. */
export const lost = (i: StoppedItem) => i.state === "cut" || i.state === "failed" || !!i.silent || i.where === STOPPED_BY_YOU;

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
    return { id, channelId, chat, agentId, kind, what, where: whereOf(i), state, jobId, resumed, ...(unsure(i) && { unsure: true, carryOn }), ...(lost(i) && { lost: true }) };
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

/** Hebrew or Arabic in an English line, in its own direction: with Latin words in it, it would read out of order. */
const own = (s: string) => (/[\u0590-\u08ff]/.test(s) ? `\u2068${s}\u2069` : s);

const jobName = (i: StoppedItem) => `**${i.jobId}** (${own(i.what.replace(/^Job \S+: /, ""))})`;

/** What a teammate says in a chat when its jobs there are asked to stop. */
export const closingText = (jobs: StoppedItem[]) =>
  jobs.length === 1 ? `Closing ${jobName(jobs[0])}, saving where I am.` : `Closing ${jobs.length} jobs, saving where I am:\n${jobs.map((i) => `- ${jobName(i)}`).join("\n")}`;

/** Without heading marks and line breaks, but with each item of a list on its own line, for cutTo. */
const flat = (s: string) =>
  `\n${s.replace(/^[ \t]*#+[ \t]+/gm, "")}`.split(/\n\s*(?:[-*•+][ \t]+|(?=\d+[.)][ \t]))/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
/** On one line, with the items after each other, each in its own direction. */
const cutTo = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s).split("\n").map(own).join("; ");

/** Text that brings its own label ("Still left: …", "Warning: …", in any language), at its start or after a sentence. */
const LABELLED = /(?:^[\s>*_•+-]*|[.;!?)]\s+)[^\s.:;][^.:;]{0,40}:(?:[\s*_]|$)/;

/**
 * What's done and what's left in a report, from the lines SAVE_PROMPT asks for ("Done: …", or as a heading). A part goes
 * on over the empty lines in a list, and ends at the next label or heading, or at a new paragraph. `more`: the report
 * says more than these two. `rest`: that, and what follows "Done" without clearly being done. It may be a warning, or work
 * that's left, so a report that has any isn't simply finished.
 */
function parts(report: string): { done?: string; left?: string; more: boolean; rest: string } {
  const found: { done?: string; left?: string } = {};
  let at: "done" | "left" | undefined;
  let gap = false; // after an empty line
  let more = false;
  let list = false; // the label had nothing after it: the items under it are its own
  const rest: string[] = [];
  // "Done: this. Left: that." on one line is two.
  for (const line of report.replace(/([.;!)])[ \t]+(?=[*_]*(?:Done|Left)[*_]*:)/g, "$1\n").split("\n")) {
    const label = line.match(/^[\s>*_-]*(?:#+[ \t]+)?[*_]*(Done|Left)[*_]*:[*_]*(.*)$/i) ?? line.match(/^\s*(?:#+[ \t]+[*_]*|\*\*|__)(Done|Left)[*_]*()\s*$/i);
    if (label) {
      at = label[1].toLowerCase() as "done" | "left";
      const text = label[2].trim();
      found[at] = `${found[at] ? `${found[at]}\n` : ""}${text}`;
      list = !text;
      if (at === "done" && LABELLED.test(text)) rest.push(text);
      gap = false;
    } else if (!line.trim()) gap = true;
    else {
      const goesWith = /^(?:\s+\S|[-*•+][ \t]|\d+[.)][ \t])/.test(line);
      if (at && (/^\s*#+[ \t]/.test(line) || (gap && found[at] && !goesWith))) at = undefined;
      if (!at || (at === "done" && (LABELLED.test(line) || !(list ? goesWith || !found.done : /^\s+[^\s*•+-]/.test(line))))) rest.push(line);
      if (at) found[at] += `\n${line}`;
      else more = true;
      gap = false;
    }
  }
  return { done: flat(found.done ?? "") || undefined, left: flat(found.left ?? "") || undefined, more, rest: flat(rest.join("\n")) };
}

/** What's done and left, in short, and where the rest is if there's more. A report without those two is cut short instead. */
export function shortReport(report: string): string {
  const { done, left, more } = parts(report);
  const all = flat(report);
  const rows = done || left ? [done && `Done: ${cutTo(done, 300)}`, left && `Left: ${cutTo(left, 300)}`] : [cutTo(all, 500)];
  const cut = done || left ? more || [done, left].some((s) => s && s.length > 300) : all.length > 500;
  return [...rows, cut && "… The full report is on the job's card."].filter(Boolean).join("\n");
}

const CUT = {
  time: "didn't stop in time, so it was closed where it was, without a report.",
  sent: "was stopped when you sent the list, before it could report.",
  closed: "was stopped because Harmonia closed, before it could report.",
};

/** `where` of a job that hadn't done anything yet: what comes after it is from an earlier run. */
export const JUST_STARTED = "Had only just started.";

const lastStep = (i: StoppedItem, n: number) =>
  i.where.startsWith(JUST_STARTED) ? cutTo(flat(`It had${i.where.slice(3)}`), n) : `The last step I know of: ${cutTo(flat(i.where.replace(/^Last seen: /, "")), n)}`;

/** What happened to a job that has no report to go by. */
function lostText(i: StoppedItem, n: number): string {
  if (i.state === "cut") return `${i.why ? CUT[i.why] : "was stopped before it could report."} ${lastStep(i, n)}`;
  if (i.silent) return `is closed, but it left no report. ${lastStep(i, n)}`;
  if (i.state === "failed") return `failed before it could stop: ${cutTo(flat(i.where), n)}`;
  return "is closed: you stopped it.";
}

const needsText = (i: StoppedItem, where: string) => (i.needs?.length ? ` It needs your OK for ${i.needs.join(", ")}: the card is in ${where}.` : "");

/** What a teammate says once its jobs in a chat are closed: what's done and left, or plainly that it doesn't know. */
export const closedText = (jobs: StoppedItem[]) => jobs.map(closedJob).join("\n\n");

function closedJob(i: StoppedItem): string {
  const needs = needsText(i, "this chat");
  if (lost(i)) return `${jobName(i)} ${lostText(i, 300)}${needs}`;
  const how = unsure(i)
    ? `is closed, but may not be finished: ${i.left!.join(", ")} was still running.`
    : i.state === "done"
      ? "is closed, and had ended by itself."
      : "is closed.";
  return `${jobName(i)} ${how}${needs}\n${shortReport(i.where)}`;
}

/** How many the last message names: with more, it says how many. */
const NAMED = 10;

/**
 * Once, when everything has stopped and the list is on disk: what's left in each job, first the ones that have no report.
 * A reply that was cut off is only named here.
 */
export function allClosedText(items: StoppedItem[]): string {
  const rows: { first: number; text: string }[] = [];
  let finished = 0;
  for (const i of items) {
    if (i.kind === "reply" && lost(i)) rows.push({ first: 1, text: `${nameOf(i.agentId)} in ${i.chat}: ${i.where === STOPPED_BY_YOU ? "you stopped a reply." : "a reply was cut off before the end."}` });
    if (i.kind !== "job") continue;
    const who = `${nameOf(i.agentId)} in ${i.chat}: ${jobName(i)}`;
    const needs = needsText(i, "that chat");
    if (lost(i)) {
      rows.push({ first: 0, text: `${who} ${lostText(i, 160)}${needs}` });
      continue;
    }
    const { done, left, rest } = parts(i.where);
    const nothing = /^(?:nothing|none)(?: else)?(?: is)?(?: left)?(?: to do)?\.?$/i.test(left ?? "");
    if (i.state === "done" && !unsure(i) && (i.where === noWords(true) || (!rest && (!left || nothing)))) {
      finished++;
      continue;
    }
    const [label, says] = left && !(nothing && rest) ? ["Left", left] : rest && (done || left) ? ["Its report also says", rest] : ["Its report", flat(i.where)];
    const text = cutTo(says, 200);
    const card = rest || says.length > 200 ? `${/[.!?…]\u2069?$/.test(text) ? "" : "."} Read the full report on its card.` : "";
    const open = unsure(i) ? ` may not be finished: ${i.left!.join(", ")} was still running.` : "";
    rows.push({ first: needs ? 1 : 2, text: `${who}${open || (needs ? "." : "")}${needs}${open || needs ? " " : ". "}${label}: ${text}${card}` });
  }
  rows.sort((a, b) => a.first - b.first);
  const n = items.filter(lost).length;
  const over = rows.length - NAMED;
  return [
    n ? `Everything is closed, but ${n} ${n === 1 ? "wasn't" : "weren't"} saved. It's safe to close Harmonia.` : "Everything is closed and saved. It's safe to close Harmonia.",
    rows.length ? `\nWhat's left:\n${rows.slice(0, NAMED).map((r) => `- ${r.text}`).join("\n")}` : "",
    over > 0 && `\nAnd ${over} more: the Heading out list in Harmonia has them all.`,
    finished && `\n${finished} ${finished === 1 ? "job" : "jobs"} had finished.`,
  ].filter(Boolean).join("\n");
}
