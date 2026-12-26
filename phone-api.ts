// What a paired phone (phones.ts) gets besides the page: one short summary for its widgets, a channel's messages as plain
// text, and pushes for what happens while its page isn't in front. "Waiting on you" and unread mean here what they mean
// on the page (public/app.js: isWaiting, and the unread count in onEvent), so a widget never disagrees with the app.
import type { ApnsResult, sendPush } from "./apns";
import { ROSTER, USER_NAME, teammate } from "./roster";
import { NotifyRules, type Notice, type NotifyContext } from "./notify-rules";
import { channels, messages, type Channel, type Job, type Message } from "./store";
import { targetKey, type Device, type NotifyLevel, type Phones, type PushTarget } from "./phones";
import type { Event, SessionView } from "./team";

const TEXT = 300;
const CHANNELS = 30;
const NO_AVATAR = "🤖"; // a teammate that isn't on the team any more, as on the page

type Who = { author: string; authorName: string; avatar?: string };
type Line = Who & { kind: string; text: string; ts: number };
export type Summary = {
  user: string;
  at: number;
  server: { name: string; version: string };
  badge: number;
  waiting: { id: string; channelId: string; channel: string; kind: "permission" | "tools" | "question"; agentId: string; agent: string; avatar: string; text: string; ts: number }[];
  working: { agentId: string; agent: string; avatar: string; channelId: string; channel: string; what: "chat" | "job"; jobId?: string; title?: string; since: number }[];
  channels: { id: string; name: string; label: string; dm: boolean; unread: number; last?: Line }[];
  team: { id: string; name: string; avatar: string; role: string; status: "idle" | "working" | "waiting" }[];
};

/** A channel as you read it: "#name", or the teammate's name for your DM with them. */
const labelOf = (c: Channel) => (c.dm ? (teammate(c.dm)?.name ?? c.dm) : `#${c.name}`);
const mate = (id: string) => ({ agentId: id, agent: teammate(id)?.name ?? id, avatar: teammate(id)?.avatar ?? NO_AVATAR });
const clip = (s: string) => {
  const chars = [...s]; // by character, so an emoji isn't cut in half
  return chars.length > TEXT ? `${chars.slice(0, TEXT - 1).join("")}…` : s;
};

function writer(m: Message): Who {
  if (m.meta?.sender) return { author: "user", authorName: m.meta.sender.name }; // an app posting for you (senders.ts)
  if (m.author === "user") return { author: "user", authorName: USER_NAME };
  if (m.author === "guest") return { author: "guest", authorName: m.meta?.guest?.name ?? "Someone" };
  if (m.author === "system") return { author: "system", authorName: "Harmonia" };
  return { author: m.author, authorName: mate(m.author).agent, avatar: mate(m.author).avatar };
}

/** A message in plain words, its cards and files too. A permission says the whole command: you may answer it from a widget. */
function said(m: Message): string {
  const p = m.meta?.permission;
  if (p) return clip(`wants to use ${NotifyRules.asked(p)}`);
  const r = m.meta?.toolRequest;
  if (r) return clip(`asks for ${r.tools.map((t) => t.name).join(", ")}: ${NotifyRules.plain(r.reason)}`);
  const files = m.meta?.files ?? [];
  const attached = files.length ? `📎 ${files.length > 1 ? `${files.length} files` : files[0].name}` : "";
  return clip([attached, NotifyRules.plain(m.text)].filter(Boolean).join(" "));
}
const asLine = (m: Message): Line => ({ ...writer(m), kind: m.kind ?? "text", text: said(m), ts: m.ts });

// ---------- Unread and waiting ----------

/** Counts on the page's badge: something a teammate (or a guest in Slack) wrote, not its status lines or "checking…". */
const counts = (m: Message) => m.author !== "user" && m.author !== "system" && m.kind !== "status" && !m.meta?.interim;

/**
 * Messages this phone hasn't read: those after the last one it said it read, or after you paired it, or after the last
 * thing you wrote there yourself, wherever you wrote it.
 */
export function unread(d: Device, c: Channel): number {
  if (c.status === "archived") return 0;
  const since = d.seen?.[c.id] ?? d.createdAt;
  const all = messages.get(c.id) ?? [];
  let n = 0;
  for (let i = all.length - 1; i >= 0 && all[i].ts > since; i--) {
    if (all[i].author === "user" && !all[i].meta?.sender) break;
    if (counts(all[i])) n++;
  }
  return n;
}

/** The number on the app's icon: as in the page's title, a muted channel doesn't count. */
export const badge = (d: Device) => [...channels.values()].reduce((n, c) => n + (d.muted?.includes(c.id) ? 0 : unread(d, c)), 0);

const waitingKind = (m: Message) =>
  m.meta?.permission?.status === "pending" ? "permission" : m.meta?.toolRequest?.status === "pending" ? "tools" : m.meta?.ask?.open ? "question" : undefined;

// ---------- The summary and a channel's messages ----------

/** Since when each teammate has been answering in the channel it's in now; the sessions themselves don't say. */
export class ChatClock {
  private at = new Map<string, { channelId: string; since: number }>();
  constructor(private now: () => number = Date.now) {}
  update(sessions: SessionView[]) {
    for (const s of sessions) {
      if (!s.busyIn) this.at.delete(s.agentId);
      else if (this.at.get(s.agentId)?.channelId !== s.busyIn) this.at.set(s.agentId, { channelId: s.busyIn, since: this.now() });
    }
  }
  since = (agentId: string) => this.at.get(agentId)?.since ?? this.now();
}

export function summary(d: Device, o: { server: { name: string; version: string }; sessions: SessionView[]; clock: ChatClock; now?: number }): Summary {
  const all = [...channels.values()];
  const live = all.filter((c) => c.status !== "archived"); // an archived channel can't be answered, so nothing waits there
  const place = (c: Channel) => ({ channelId: c.id, channel: labelOf(c) });
  const waiting = live
    .flatMap((c) =>
      (messages.get(c.id) ?? []).flatMap((m) => {
        const kind = waitingKind(m);
        return kind ? [{ id: m.id, ...place(c), kind, ...mate(m.author), text: said(m), ts: m.ts } as const] : [];
      }),
    )
    .sort((a, b) => b.ts - a.ts);
  const working: Summary["working"] = [
    ...o.sessions.flatMap((s) => {
      const c = s.busyIn ? channels.get(s.busyIn) : undefined;
      return c ? [{ ...mate(s.agentId), ...place(c), what: "chat" as const, since: o.clock.since(s.agentId) }] : [];
    }),
    ...all.flatMap((c) => c.jobs.filter((j) => j.status === "running").map((j) => ({ ...mate(j.agentId), ...place(c), what: "job" as const, jobId: j.id, title: clip(j.title), since: j.startedAt }))),
  ].sort((a, b) => a.since - b.since);
  const lastIn = (c: Channel) => (messages.get(c.id) ?? []).findLast((m) => m.kind !== "status");
  return {
    user: USER_NAME,
    at: o.now ?? Date.now(),
    server: o.server,
    badge: badge(d),
    waiting,
    working,
    channels: live
      .map((c) => ({ c, last: lastIn(c) }))
      .sort((a, b) => (b.last?.ts ?? b.c.createdAt) - (a.last?.ts ?? a.c.createdAt))
      .slice(0, CHANNELS)
      .map(({ c, last }) => ({ id: c.id, name: c.name, label: labelOf(c), dm: !!c.dm, unread: unread(d, c), ...(last && { last: asLine(last) }) })),
    team: ROSTER.map((t) => ({
      id: t.id,
      name: t.name,
      avatar: t.avatar,
      role: t.role,
      status: working.some((w) => w.agentId === t.id) ? "working" : waiting.some((w) => w.agentId === t.id) ? "waiting" : "idle",
    })),
  };
}

/** A channel's latest messages, oldest first, without the job status updates and "checking…" lines. */
export function channelMessages(c: Channel, limit: number) {
  const list = (messages.get(c.id) ?? []).filter((m) => m.kind !== "status" && !m.meta?.interim).slice(-limit);
  return { channel: { id: c.id, name: c.name, label: labelOf(c), dm: !!c.dm }, messages: list.map((m) => ({ id: m.id, ...asLine(m) })) };
}

// ---------- The routes ----------

export type PhoneApiDeps = { phones: Phones; sessions: () => SessionView[]; clock: ChatClock; apns: () => boolean; now?: () => number };

const LEVELS: NotifyLevel[] = ["all", "mentions", "off"];

/** Answers /api/mobile/… for a paired phone; undefined for a path it doesn't have. `body` is an object, of whatever the
 * phone put in it: every field is checked to be what it should be before it's used. */
export function phoneApi(d: Device, method: string, url: URL, body: any, deps: PhoneApiDeps): { status?: number; data: unknown } | undefined {
  const path = url.pathname.slice("/api/mobile/".length);
  const post = method === "POST";
  const now = deps.now ?? Date.now;
  const bad = (error: string, status = 400) => ({ status, data: { error } });
  if (path === "summary" && !post) return { data: summary(d, { server: deps.phones.server(), sessions: deps.sessions(), clock: deps.clock, now: now() }) };
  const ch = path.match(/^channels\/([^/]+)\/messages$/);
  if (ch && !post) {
    const c = channels.get(ch[1]);
    if (!c) return bad("No such channel.", 404);
    const limit = Math.floor(Number(url.searchParams.get("limit") ?? 20));
    return { data: channelMessages(c, Math.min(Math.max(limit || 20, 1), 200)) };
  }
  if (path === "push" && post) {
    if (body.token === null) deps.phones.setPush(d, undefined);
    else {
      const push = pushTarget(body);
      if (typeof push === "string") return bad(push);
      deps.phones.setPush(d, push);
    }
    return { data: { ok: true, apns: deps.apns() } };
  }
  if (path === "seen" && post) {
    const { channelId, ts } = body;
    if (typeof channelId !== "string" || !channels.has(channelId)) return bad("No such channel.", 404);
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return bad("ts is the time of the last message read, in milliseconds.");
    // Not past now: a phone whose clock is ahead would hide what's written until its time comes.
    deps.phones.setSeen(d, channelId, Math.min(ts, now()));
    return { data: { ok: true } };
  }
  if (path === "prefs" && post) {
    if (!LEVELS.includes(body.notify)) return bad(`notify is one of ${LEVELS.join(", ")}.`);
    // Only channels there are, so the list can't grow without end.
    deps.phones.setPrefs(d, body.notify, Array.isArray(body.muted) ? [...new Set<string>(body.muted.filter((id: unknown) => typeof id === "string" && channels.has(id)))] : []);
    return { data: { ok: true } };
  }
}

/** Where to send a phone's pushes. The token goes in the path of a request to Apple, so it's checked to be one. */
function pushTarget(b: any): PushTarget | string {
  if (typeof b.token !== "string" || !/^[0-9a-f]{32,400}$/i.test(b.token)) return "token is the phone's APNs device token, in hex.";
  if (b.env !== "sandbox" && b.env !== "production") return 'env is "sandbox" or "production".';
  if (typeof b.topic !== "string" || !/^[A-Za-z0-9.-]{1,155}$/.test(b.topic)) return "topic is the app's bundle id.";
  return { token: b.token.toLowerCase(), env: b.env, topic: b.topic };
}

// ---------- Pushes ----------

export class PhonePushes {
  private jobs = new Map<string, Job["status"]>(); // `${channel id}:${job id}` → its status at its last event

  constructor(private deps: { phones: Phones; send: typeof sendPush; apns: () => boolean }) {
    for (const c of channels.values()) for (const j of c.jobs) this.jobs.set(`${c.id}:${j.id}`, j.status);
  }

  /** Every channel event goes by here; the ones that notify you go out to the phones that aren't looking. A failure here
   * is logged and no more: the event is on its way to the page and to Slack. */
  onEvent(e: Event) {
    try {
      this.follow(e);
    } catch (err) {
      console.error("[phones] a notification failed:", err);
    }
  }

  private follow(e: Event) {
    if (e.type === "message") {
      const m = e.message;
      this.each(e.channelId, m.author, (ctx) => NotifyRules.forMessage(m, ctx), { message: m.id, kind: m.kind ?? "text" });
    } else if (e.type === "job") {
      // A job sends an event for every step it takes, and the object is the same one each time, so what it was before
      // has to be remembered here.
      const key = `${e.channelId}:${e.job.id}`;
      const status = this.jobs.get(key);
      this.jobs.set(key, e.job.status);
      if (!status || status === e.job.status) return;
      const card = messages.get(e.channelId)?.find((m) => m.kind === "job" && m.meta?.jobId === e.job.id);
      this.each(e.channelId, e.job.agentId, (ctx) => NotifyRules.forJob({ status }, e.job, ctx), { ...(card && { message: card.id }), kind: "job" });
    }
  }

  private each(channelId: string, agentId: string, rule: (ctx: NotifyContext) => Notice | null, about: { message?: string; kind: string }) {
    if (!this.deps.apns()) return;
    const c = channels.get(channelId);
    const t = teammate(agentId);
    const sent = new Set<string>();
    for (const d of this.deps.phones.list()) {
      if (!d.push || this.deps.phones.replaced(d) || this.deps.phones.inFront(d.id)) continue;
      // Two entries can mean the same phone, or one can claim another's target. The phone gets it once, if either wants
      // it: so an entry can never keep another phone's notifications from it.
      if (sent.has(targetKey(d.push))) continue;
      const n = rule({
        user: USER_NAME,
        teammate: t && { name: t.name, avatar: t.avatar },
        channel: c && { name: c.name, dm: c.dm, label: labelOf(c) },
        level: d.notify ?? "all",
        muted: !!d.muted?.includes(channelId),
        looking: false,
      });
      if (!n) continue;
      sent.add(targetKey(d.push));
      void this.deliver(d, {
        aps: {
          alert: { title: n.title, body: n.body },
          sound: "default",
          badge: badge(d),
          "thread-id": channelId,
          category: n.category,
          ...(n.urgent && { "interruption-level": "time-sensitive" }),
          // Lets iOS wake the app for a moment when the push arrives, so it can refresh its widgets while it's closed.
          "content-available": 1,
        },
        channel: channelId,
        ...about,
      });
    }
  }

  /** A notification you ask for, from the Phones panel. An error says what's missing. */
  async test(d: Device): Promise<string | undefined> {
    if (!this.deps.apns()) return "This Mac has no Apple push key yet. Set apnsKeyFile, apnsKeyId and apnsTeamId in Settings.";
    if (!d.push) return `${d.name} hasn't turned on notifications yet. Open Harmonia on it and allow them there.`;
    const body = `Notifications from ${this.deps.phones.server().name} reach this phone.`;
    const r = await this.deliver(d, { aps: { alert: { title: "Harmonia", body }, sound: "default", badge: badge(d) } });
    if (r.ok) return;
    if (r.gone) return `Apple says ${d.name} doesn't take Harmonia's notifications any more. Open the app on it to turn them on again.`;
    return r.status ? `Apple refused the notification: ${r.reason} (${r.status}).` : r.reason; // no answer: the reason is a sentence
  }

  private async deliver(d: Device, payload: object): Promise<ApnsResult> {
    const push = d.push!;
    const r = await this.deps.send(push, payload);
    if (!r.ok) {
      console.error(`[phones] a notification for ${d.name} didn't go out: ${r.reason}${r.status ? ` (${r.status})` : ""}`);
      if (r.gone) this.deps.phones.forgetPush(push);
    }
    return r;
  }
}
