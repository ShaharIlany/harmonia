import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import indexHtml from "./public/index.html" with { type: "file" };
import appJs from "./public/app.js" with { type: "file" };
import agentPageJs from "./public/agent-page.js" with { type: "file" };
import slackPageJs from "./public/slack-page.js" with { type: "file" };
import usagePageJs from "./public/usage-page.js" with { type: "file" };
import setupPageJs from "./public/setup-page.js" with { type: "file" };
import phonesPageJs from "./public/phones-page.js" with { type: "file" };
import planUsageJs from "./public/plan-usage.js" with { type: "file" };
import notifyRulesJs from "./public/notify-rules.js" with { type: "file" };
import notificationsJs from "./public/notifications.js" with { type: "file" };
import pictureViewerJs from "./public/picture-viewer.js" with { type: "file" };
import feedbackJs from "./public/feedback.js" with { type: "file" };
import markdownJs from "./public/markdown.js" with { type: "file" };
import transcriptJs from "./public/transcript.js" with { type: "file" };
import transcriptHtml from "./public/transcript.html" with { type: "file" };
import listsJs from "./public/lists.js" with { type: "file" };
import cardsJs from "./public/cards.js" with { type: "file" };
import styleCss from "./public/style.css" with { type: "file" };
import rubikTtf from "./public/fonts/Rubik.ttf" with { type: "file" };
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { openFolder, openInChrome, openPath, openUrl, revealPath, run, runInTerminal } from "./platform";
import { EFFORTS, MODELS, deleteMemory, installStarterAgents, listMemories, memoryDir, readAgent, readMemory, validMemoryName, writeAgent, writeMemory } from "./agents";
import { CHAT_EFFORTS, CHAT_MODELS, ROSTER, USER_NAME, teammate, updateTeammate } from "./roster";
import { CLAUDE, onUsage, probeUsage, type Usage } from "./runner";
import { CHANNEL_STATUSES, PERMISSION_MODES, agentSessions, channels, createChannel, dmOf, messages, saveChannels, saveMessages,type Channel, type ChannelStatus, type Message } from "./store";
import { CLICKUP_TASK_PREFIX, CLICKUP_WORKSPACE } from "./paths";
import { setting } from "./env";
import { applyUpdate, cantRestart, checkForUpdates, noteActivity, restartPending, restartWhenIdle, startUpdates, updateStatus, type UpdateStatus } from "./updates";
import { DEFAULT_CWD, TEAM_AGENTS, Team, allChannels, defaultPermissionMode, jobTitle,type Event } from "./team";
import { SlackBridge, type SlackEvent } from "./slack";
import { claudeProjects } from "./projects";
import { fixLedger, usageSummary } from "./usage";
import { readTranscript, sessionFile, subagentFile, subagents } from "./transcript";
import { liveSettings, readSettings, saveSettings, setupChecks } from "./setup";
import { handleMcp } from "./mcp";
import { createSender, deleteSender, listSenders, regenerateToken, senderLogo, updateSender, type SenderView } from "./senders";
import { Tunnel, type TunnelState } from "./tunnel";
import { DEFAULT_PORT, LOCAL, NOT_PAIRED, Phones, isProxied, type Caller, type PhonesView, type Socket } from "./phones";
import { ChatClock, PhonePushes, phoneApi } from "./phone-api";
import { plainError } from "./plain-error";
import { apnsConfig, closePushes, sendPush } from "./apns";
import { INLINE_IMAGE, MAX_FILE, attachmentPath, dropUnsent, fileSize, findAttachment, saveAttachment, stage, takeStaged } from "./attachments";

const PORT = Number(process.env.PORT ?? 4747);
// The page's files, embedded in the compiled app.
const PUBLIC: Record<string, string> = {
  // Bun's types call an imported .html a bundle, but with `type: "file"` it is the path, like the others.
  "index.html": indexHtml as unknown as string,
  "app.js": appJs,
  "agent-page.js": agentPageJs,
  "slack-page.js": slackPageJs,
  "usage-page.js": usagePageJs,
  "setup-page.js": setupPageJs,
  "phones-page.js": phonesPageJs,
  "plan-usage.js": planUsageJs,
  "notify-rules.js": notifyRulesJs,
  "notifications.js": notificationsJs,
  "picture-viewer.js": pictureViewerJs,
  "feedback.js": feedbackJs,
  "markdown.js": markdownJs,
  "transcript.js": transcriptJs,
  "transcript.html": transcriptHtml as unknown as string,
  "lists.js": listsJs,
  "cards.js": cardsJs,
  "style.css": styleCss,
  "fonts/Rubik.ttf": rubikTtf,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only this page may drive the team: the agents can edit files and run commands.
const ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
// A page on another site can point its own name at 127.0.0.1 (DNS rebinding) and then read any GET without an Origin
// check. Its requests still carry its own name in Host, so reading needs Host to be this server's.
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

const sockets = new Set<ServerWebSocket<Socket>>();
/** The page here at the Mac, and not the phones: the pairing code goes this way. */
const broadcastHere = (e: { type: "phones"; phones: PhonesView }) => {
  const data = JSON.stringify(e);
  for (const s of sockets) if (!s.data?.device) s.send(data);
};
/** Slack as a phone's page shows it: without the code that would let someone else in there. */
const slackForPhone = <T extends { pairCode?: string }>(s: T): T => ({ ...s, pairCode: undefined });
let toSlack: ((e: Event) => void) | undefined; // the Slack bridge (below) follows every channel event
let toPhones: ((e: Event) => void) | undefined; // and so do the pushes to phones
const chatClock = new ChatClock();
const broadcast = (e: Event | SlackEvent | { type: "roster"; roster: typeof ROSTER } | { type: "senders"; senders: SenderView[] } | { type: "tunnel"; tunnel: TunnelState } | { type: "usage"; usage: Usage } | { type: "appUpdate"; update: UpdateStatus }) => {
  const data = JSON.stringify(e);
  // The tunnel and updates are the Mac's own business (macOnly, phones.ts).
  const forPhones = e.type === "tunnel" || e.type === "appUpdate" ? undefined : e.type === "slack" ? JSON.stringify({ ...e, slack: slackForPhone(e.slack) }) : data;
  for (const s of sockets) {
    const d = s.data?.device ? forPhones : data;
    if (d !== undefined) s.send(d);
  }
  if ("channelId" in e || e.type === "channel") toSlack?.(e as Event); // "channel": its status and task, in Slack's topic
  if (e.type === "sessions") chatClock.update(e.sessions);
  toPhones?.(e as Event);
};
mkdirSync(TEAM_AGENTS, { recursive: true });
installStarterAgents(ROSTER.map((t) => t.id)); // before anything can wake a teammate
const team = new Team(broadcast, `http://127.0.0.1:${PORT}`);
// Before any run: older ledger lines counted each session's running total as the run's cost (usage.ts, fixLedger).
fixLedger((r) =>
  r.kind === "job"
    ? channels.get(r.channelId ?? "")?.jobs.find((j) => j.id === r.jobId)?.sessionId
    : r.kind === "chat"
      ? agentSessions[r.agentId ?? ""]?.sessionId
      : channels.get(r.channelId ?? "")?.mozart?.sessionId,
);

/** Your reaction on a message (one at a time, like a teammate's), or none. From the page, or from Slack. */
function setReaction(ch: Channel, msg: Message, emoji: string | undefined) {
  msg.meta ??= {};
  msg.meta.reactions = [...(msg.meta.reactions ?? []).filter((x) => x.by !== "user"), ...(emoji ? [{ by: "user", emoji }] : [])];
  saveMessages(ch.id);
  broadcast({ type: "update", channelId: ch.id, message: msg });
  if (emoji) team.setAsk(ch, msg.id, false);
}

// Slack (slack.ts): one Slack app the teammates talk through, your DM with it, and linked channels and group DMs.
const slack = new SlackBridge({
  emit: broadcast,
  post: (ch, text, from) => team.userMessage(ch, text, from.replyTo, { via: "slack", slack: from.slack, files: from.files, voice: from.voice }),
  guest: (ch, name, text, slackId, ref, files, voice) => team.guestMessage(ch, name, text, slackId, ref, files, voice),
  note: (ch, text) => void team.post(ch, { author: "system", text, meta: { via: "slack" } }),
  react: setReaction,
  feedback: (ch, messageId, text) => team.feedback(ch, messageId, text, { via: "slack" }),
  decideTools: (ch, messageId, decision) => team.decideTools(ch, messageId, decision),
  decide: (ch, messageId, decision) => team.decide(ch, messageId, decision),
  continueAfterPause: (ch, messageId) => team.continueAfterPause(ch, messageId),
  openSession: (ch, jobId) => openJobSession(ch, jobId),
  channelCreated: (channel) => broadcast({ type: "channel", channel }),
  channelChanged: (channel) => broadcast({ type: "channel", channel }),
  setStatus: (ch, status) => setStatus(ch, status),
  setTask: (ch, task) => team.setTask(ch, task),
  answering: (channelId, agentId) => team.answering(channelId, agentId).answers,
  log: (event, fields) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields })),
});
toSlack = (e) => slack.onEvent(e);
slack.start();

/** A channel's status, from the page or from Slack. Slack follows: an archived channel leaves it, an unarchived one gets a new Slack channel. */
function setStatus(ch: Channel, status: ChannelStatus | undefined): string | undefined {
  const before = ch.status;
  const err = team.setStatus(ch, status);
  if (!err) slack.statusChanged(ch, before);
  return err;
}

/** A new channel, from the page or from /mcp: shown everywhere, and in Slack when it's connected. */
function newChannel(name: string, cwd: string): Channel {
  const ch = createChannel(name, cwd);
  broadcast({ type: "channel", channel: ch });
  slack.channelAdded(ch); // a private Slack channel for it, when Slack is connected
  return ch;
}

// What a sender (senders.ts) does through /mcp goes the way the page's own requests go.
const mcpDeps = {
  post: (ch: Channel, text: string, sender: { id: string; name: string }) => void team.userMessage(ch, text, undefined, { sender }),
  create: newChannel,
  archive: (ch: Channel) => setStatus(ch, "archived"),
  defaultCwd: DEFAULT_CWD,
  used: noteActivity,
};

if (!channels.size) createChannel("general", DEFAULT_CWD);
dropUnsent(messages);

// A bug in a timer or promise chain is logged, not fatal: the server and everyone's chats keep running.
process.on("uncaughtException", (e) => console.error("Uncaught exception:", e instanceof Error ? e.stack ?? e : e));
process.on("unhandledRejection", (e) => console.error("Unhandled rejection:", e instanceof Error ? e.stack ?? e : e));
// The sidebar's tunnel (tunnel.ts) ends with the server, so no cloudflared is left serving a port nobody listens on.
// The fixed address for the tunnel (settings tunnelHostname), read again at each start so setting one needs no restart.
const tunnelDomain = () => {
  const s = liveSettings();
  return typeof s.tunnelHostname === "string" && s.tunnelHostname ? { hostname: s.tunnelHostname, name: typeof s.tunnelName === "string" && s.tunnelName ? s.tunnelName : "harmonia" } : undefined;
};
// Paired phones (phones.ts): a listener of their own on the network while phone access is on, with the page and API below
// behind it.
const phones = new Phones({
  handle: (req, server, caller) => app.fetch(req, server, caller),
  websocket: { open: (ws) => app.websocket.open!(ws), close: (ws, code, reason) => app.websocket.close!(ws, code, reason), message: () => {} },
  settings: () => {
    const s = liveSettings();
    const port = Number(setting("MOBILE_PORT") ?? s.mobilePort);
    return { on: s.mobileOn === true, port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT, tunnel: s.mobileTunnel === true };
  },
  user: USER_NAME,
  version: () => updateStatus().version ?? "dev",
  tunnelUrl: () => tunnel.status().url,
  apns: () => !!apnsConfig(),
  changed: () => broadcastHere({ type: "phones", phones: phones.view() }),
});
const pushes = new PhonePushes({ phones, send: sendPush, apns: () => !!apnsConfig() });
toPhones = (e) => pushes.onEvent(e);
const tunnel = new Tunnel(
  (req) => handleMcp(req, mcpDeps),
  (t) => {
    broadcast({ type: "tunnel", tunnel: t });
    broadcastHere({ type: "phones", phones: phones.view() }); // its address is one of the phones'
  },
  setting("STUB") ? { published: async () => true } : {},
  tunnelDomain,
  { fetch: (req, server) => phones.fromTunnel(req, server), websocket: phones.websocket() },
);
// A tunnel you left open comes back after a restart or an update (tunnelOn, set by the Tunnel button).
if (liveSettings().tunnelOn === true) {
  const err = tunnel.start();
  if (err) console.error(`[tunnel] couldn't be reopened: ${err}`);
}
process.on("exit", () => (tunnel.exit(), phones.exit(), closePushes()));
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => (slack.stop(), tunnel.exit(), phones.exit(), process.exit(0)));

// Over-the-air updates (updates.ts). "Restart to update" restarts now: whatever is working is written down first and
// picked up again by the next build. An automatic install waits until no teammate or job is working.
const working = () => team.sessions().filter((s) => s.busyIn).length + allChannels().reduce((n, c) => n + c.jobs.filter((j) => j.status === "running").length, 0);
startUpdates({ notify: (update) => broadcast({ type: "appUpdate", update }), busy: working, beforeRestart: () => team.closeForRestart() });
team.resumeAfterRestart();

// Plan usage (5-hour and weekly windows): every run reports it, and a tiny probe fills it in when nothing ran lately.
let usage: Usage | undefined;
onUsage((u) => {
  usage = u;
  broadcast({ type: "usage", usage: u });
});
let probing: Promise<void> | undefined;
function refreshUsage(maxAgeMs: number) {
  if (probing || (usage && Date.now() - usage.at < maxAgeMs)) return;
  probing = probeUsage(TEAM_AGENTS).catch(() => {}).finally(() => (probing = undefined));
}
refreshUsage(0);

const json = (data: unknown, status = 200) => Response.json(data, { status });
/** The chat list's line under each channel: its latest message, clipped. */
const preview = (id: string) => {
  const m = (messages.get(id) ?? []).findLast((x: Message) => x.kind !== "status");
  const meta = { ...(m?.meta?.jobId && { jobId: m.meta.jobId }), ...(m?.meta?.files?.length && { files: m.meta.files.map((f) => ({ name: f.name, type: f.type })) }) };
  return m && { id: m.id, author: m.author, kind: m.kind ?? "text", text: m.text.slice(0, 200), ts: m.ts, meta: Object.keys(meta).length ? meta : undefined };
};
const state = () => ({
  user: USER_NAME,
  roster: ROSTER,
  models: MODELS,
  efforts: EFFORTS,
  chatModels: Object.fromEntries(Object.entries(CHAT_MODELS).map(([id, m]) => [id, m.label])),
  chatEfforts: CHAT_EFFORTS,
  teamAgents: TEAM_AGENTS,
  clickupWorkspace: CLICKUP_WORKSPACE,
  clickupTaskPrefix: CLICKUP_TASK_PREFIX,
  defaultPermissionMode: defaultPermissionMode(),
  update: updateStatus(),
  usage,
  sessions: team.sessions(),
  slack: slack.status(),
  slackLinks: slack.linkViews(),
  senders: listSenders(),
  tunnel: tunnel.status(),
  defaultCwd: DEFAULT_CWD,
  stub: !!setting("STUB"),
  channels: allChannels(),
  previews: Object.fromEntries(allChannels().map((c) => [c.id, preview(c.id)])),
  activity: Object.fromEntries(allChannels().map((c) => [c.id, team.activityFor(c.id)])),
});

/** The same for a paired phone: with who it is, and without the Mac's own business (macOnly, phones.ts). */
const stateFor = (d: { id: string; name: string }) => {
  const { teamAgents, tunnel, update, slack, ...rest } = state();
  return { ...rest, slack: slackForPhone(slack), device: { id: d.id, name: d.name } };
};

/** The folders a phone may give a new channel: the ones its New channel box offers. Whether any other folder exists on
 * the Mac isn't something a phone gets to ask. */
const offered = (path: string) => new Set([DEFAULT_CWD, ...allChannels().map((c) => c.cwd), ...claudeProjects().map((p) => p.path)].map((f) => resolve(f))).has(resolve(path));

function agentDetails(id: string) {
  const t = teammate(id)!;
  const jobs = allChannels()
    .flatMap((c) => c.jobs.filter((j) => j.agentId === id).map((j) => ({ channelId: c.id, ...j, sessionTitle: jobTitle(c, id, j.title) })))
    .sort((x, y) => Number(y.status === "running") - Number(x.status === "running") || y.startedAt - x.startedAt)
    .slice(0, 20);
  return { ...t, ...readAgent(id), memoryDir: memoryDir(id), memories: listMemories(id), session: team.sessions().find((s) => s.agentId === id), jobs };
}

// ---------- Desktop helpers (the Mac's open/osascript, Windows' start/explorer, xdg-open elsewhere) ----------

/**
 * A file attached to a message, for the page (a picture's thumbnail). Only pictures show as they are; anything else
 * downloads, and nothing in a file runs as the page (an HTML or SVG file someone attached in Slack, say).
 */
function serveFile(path: string, name: string, type: string) {
  const inline = INLINE_IMAGE.test(type);
  return new Response(Bun.file(path), {
    headers: {
      "content-type": inline ? type : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}

/** Opens a CLI session in the Claude desktop app (it imports the session by id). */
const openInClaude = (sessionId: string) => openUrl(`claude://resume?session=${sessionId}`);

/**
 * A job's session in the Claude app (the page's button, and View in Claude in Slack). An error, if it couldn't.
 * Not while the job runs: the app would resume the session next to the job's own run, answer its last step on its own
 * and fork it, so the app shows a stopped copy and anything typed there runs beside the job.
 */
async function openJobSession(ch: Channel, jobId: string): Promise<string | undefined> {
  const job = team.findJob(ch, jobId);
  if (job?.status === "running")
    return `${jobId} is still running. Opening it in Claude now would start a second copy of its session that answers on its own and splits off from the job, so it opens once the job ends. Stop it first if you need it now.`;
  const sid = job?.sessionId;
  if (!sid || !UUID.test(sid)) return "That session doesn't exist yet.";
  return (await openInClaude(sid)).code === 0 ? undefined : "Couldn't open the Claude app.";
}

let authCache: { at: number; value: unknown } | undefined;
async function cliAuth(fresh = false) {
  if (!fresh && authCache && Date.now() - authCache.at < 20_000) return authCache.value;
  // No `claude` to run at all (not installed, or not on the PATH) is "signed out" with the reason, not a failed request.
  const { out } = await run([CLAUDE, "auth", "status", "--json"]).catch((e) => ({ out: `The claude CLI didn't start: ${(e as Error).message}` }));
  let value: any;
  try {
    const s = JSON.parse(out);
    value = { loggedIn: !!s.loggedIn, method: s.authMethod, expiresAt: s.loginExpiresAt ?? null, email: s.email ?? s.account?.email ?? null };
  } catch {
    value = { loggedIn: false, error: out.trim().slice(0, 200) || "claude auth status failed" };
  }
  authCache = { at: Date.now(), value };
  return value;
}

/** Opens Terminal on `claude auth login`, which hands off to the browser sign-in. */
function startCliLogin() {
  authCache = undefined;
  return runInTerminal([CLAUDE, "auth", "login", "--claudeai"]);
}

// ---------- HTTP ----------

/**
 * The page and its API, behind every way in: the listener on this computer (below), and the ones paired phones come in on
 * (phones.ts), which have checked the phone's token by the time a request gets here. The listener says who's calling.
 */
const app = {
  websocket: {
    open: (ws) => void sockets.add(ws),
    close: (ws) => void sockets.delete(ws),
    message: () => {},
  } as WebSocketHandler<Socket>,
  async fetch(req: Request, server: Server<Socket>, caller: Caller): Promise<Response | undefined> {
    const phone = caller.kind === "device" ? caller : undefined;
    /** Whether a request that changes something comes from the page itself, and not from another site in the browser. */
    const fromPage = () => (phone ? phone.trusted : ORIGINS.has(req.headers.get("origin") ?? ""));
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return new Response("Bad request", { status: 400 }); // no Host header: nothing to answer
    }
    const p = url.pathname;

    // The MCP endpoint (mcp.ts), reached through a tunnel: not this page's Host or Origin, so a sender's bearer token
    // is what lets a request in. The sidebar's tunnel has a listener of its own (tunnel.ts); this one is for a tunnel
    // you run yourself in front of this port.
    if (p === "/mcp" && !phone) return handleMcp(req, mcpDeps);
    // Everything else, the WebSocket too, trusts that its caller is on this computer (an Origin header is easy to forge
    // outside a browser). A tunnel or proxy (cloudflared, ngrok) says it forwarded the request: through one, only /mcp
    // answers.
    if (!phone && isProxied(req)) return new Response("Only /mcp is reachable through a tunnel.", { status: 403 });

    if (p === "/ws" && !phone) {
      if (!fromPage()) return new Response("forbidden", { status: 403 });
      return server.upgrade(req, { data: {} }) ? undefined : new Response("upgrade failed", { status: 400 });
    }

    // A chat session's job tools (job-tools.ts) call back here, with a token that's only good for that turn.
    const turn = p.match(/^\/api\/turn\/([0-9a-f-]{36})\/(start_job|check_jobs|read_job|stop_job|request_tool)$/);
    if (turn && req.method === "POST") {
      const r = team.turnTool(turn[1], turn[2], await req.json().catch(() => ({})));
      return r.error ? json({ error: r.error }, 403) : json({ text: r.text });
    }

    // A file you attach in the composer: its bytes as the body (application/octet-stream, which no other site can send
    // here without asking first), its name and type in headers. It waits for the message (attachments.ts).
    const up = p.match(/^\/api\/channels\/([^/]+)\/upload$/);
    if (up && req.method === "POST") {
      if (!fromPage() || !req.headers.get("content-type")?.includes("application/octet-stream")) return json({ error: "forbidden" }, 403);
      const ch = channels.get(up[1]);
      if (!ch) return json({ error: "not found" }, 404);
      if (ch.status === "archived") return json({ error: `#${ch.name} is archived. Unarchive it to post.` }, 409);
      const size = Number(req.headers.get("content-length") ?? NaN);
      if (size > MAX_FILE) return json({ error: `That file is ${fileSize(size)}. Files are up to ${fileSize(MAX_FILE)}.` }, 413);
      let name = "file";
      try {
        name = decodeURIComponent(req.headers.get("x-file-name") ?? "") || name;
      } catch {}
      try {
        const file = await saveAttachment(ch.id, name, req.headers.get("x-file-type") ?? undefined, req.body);
        if (phone && !phone.still()) {
          rmSync(dirname(attachmentPath(ch.id, file)), { recursive: true, force: true });
          return json(NOT_PAIRED, 401);
        }
        stage(ch.id, file);
        noteActivity();
        return json(file);
      } catch (e) {
        return json({ error: `Couldn't keep ${name}: ${(e as Error).message}` }, 400);
      }
    }

    if (p.startsWith("/api/")) {
      if (!phone && req.method === "GET" && !HOSTS.has(req.headers.get("host") ?? "")) return json({ error: "forbidden" }, 403);
      if (req.method !== "GET") {
        if (!fromPage() || !req.headers.get("content-type")?.includes("application/json"))
          return json({ error: "forbidden" }, 403);
      }
      const sent: unknown = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      const body: any = sent && typeof sent === "object" ? sent : {};
      const post = req.method === "POST";
      // From here on nothing is waited for before it's done, so a phone you removed can't act any more.
      if (phone && !phone.still()) return json(NOT_PAIRED, 401);

      if (p === "/api/state") return json(phone ? stateFor(phone.device) : state());

      if (p === "/api/update/check" && post) {
        await checkForUpdates();
        return json(updateStatus());
      }
      if (p === "/api/update/apply" && post) {
        const err = await applyUpdate();
        return err ? json({ error: err }, 409) : json(updateStatus());
      }
      // Anything else you do on the page holds back an automatic install for a while.
      if (post && p !== "/api/usage") noteActivity();

      // The page asks when it's shown again; a probe runs only if no run reported usage in the last 5 minutes.
      if (p === "/api/usage" && post) {
        refreshUsage(5 * 60_000);
        return json({ usage });
      }

      if (p === "/api/usage/summary" && !post) {
        const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 7, 1), 365);
        // "1 day" means today: from local midnight, so the by-day table's last row is the whole total.
        const from = new Date();
        from.setHours(0, 0, 0, 0);
        return json(usageSummary(from.getTime() - (days - 1) * 86_400_000));
      }

      // A phone's page says when Claude Code is signed out, and nothing more: not whose account it is.
      if (p === "/api/cli-auth" && !post && phone) return json({ loggedIn: !!((await cliAuth()) as { loggedIn?: boolean }).loggedIn });
      if (p === "/api/cli-auth" && !post) return json(await cliAuth(url.searchParams.has("fresh")));
      if (p === "/api/cli-auth/login" && post) {
        const r = await startCliLogin();
        return r.code === 0 ? json({ ok: true }) : json({ error: "Couldn't open Terminal." }, 500);
      }

      // ----- Setup check and settings.json (setup.ts) -----
      if (p === "/api/setup" && !post) return json({ checks: await setupChecks(() => cliAuth(true), updateStatus()) });
      // With the default permission mode in effect now, which the page shows and the channel header marks, and whether
      // a restart for the settings can happen (and who it waits for).
      const restartState = () => ({ cant: cantRestart(), working: working(), pending: restartPending() });
      if (p === "/api/settings" && !post) return json({ ...readSettings(), defaultPermissionMode: defaultPermissionMode(), restartState: restartState() });
      if (p === "/api/settings" && post) {
        const r = saveSettings(body);
        if (!("error" in r) && ["mobileOn", "mobilePort", "mobileTunnel"].some((k) => k in body)) await phones.sync();
        return "error" in r ? json(r, 400) : json({ ...r, defaultPermissionMode: defaultPermissionMode(), restartState: restartState() });
      }
      if (p === "/api/restart" && post) {
        const err = restartWhenIdle();
        if (err) return json({ error: err }, 409);
        const n = working();
        return json({ message: n ? `Harmonia restarts when the ${n} teammate${n === 1 ? " or job" : "s or jobs"} working now ${n === 1 ? "is" : "are"} done.` : "Restarting…", restartState: restartState() });
      }

      // ----- Senders (senders.ts): apps that post through /mcp -----
      if (p === "/api/senders" && !post) return json(listSenders());
      if (p === "/api/senders" && post) {
        const r = createSender(body.name, body.logo);
        if (!("error" in r)) broadcast({ type: "senders", senders: listSenders() });
        return "error" in r ? json(r, 400) : json(r);
      }
      const sd = p.match(/^\/api\/senders\/([0-9a-f-]{8})(?:\/(logo|token|delete))?$/);
      if (sd) {
        if (sd[2] === "logo" && !post) {
          const logo = senderLogo(sd[1]);
          return logo ? new Response(logo.bytes, { headers: { "content-type": logo.type, "x-content-type-options": "nosniff", "cache-control": "no-cache" } }) : json({ error: "No logo." }, 404);
        }
        if (!post) return json({ error: "not found" }, 404);
        const r = sd[2] === "token" ? regenerateToken(sd[1]) : sd[2] === "delete" ? (deleteSender(sd[1]) ? { ok: true } : { error: "No such sender." }) : !sd[2] ? updateSender(sd[1], body) : { error: "not found" };
        if (typeof r === "string" || "error" in r) return json({ error: typeof r === "string" ? r : r.error }, 400);
        broadcast({ type: "senders", senders: listSenders() });
        return json(r);
      }

      // ----- The tunnel (tunnel.ts) for /mcp. Like all of /api, never reachable through the tunnel itself (PROXIED). -----
      if (p === "/api/tunnel" && !post) return json(tunnel.status());
      if (p === "/api/tunnel/start" && post) {
        const err = tunnel.start();
        if (!err) saveSettings({ tunnelOn: true });
        return err ? json({ error: err, ...tunnel.status() }, 400) : json(tunnel.status());
      }
      if (p === "/api/tunnel/stop" && post) return (tunnel.stop(), saveSettings({ tunnelOn: null }), json(tunnel.status()));
      if (p === "/api/tunnel/login" && post) {
        const err = tunnel.login();
        return err ? json({ error: err, ...tunnel.status() }, 400) : json(tunnel.status());
      }
      // A hostname makes the named tunnel and its DNS record, then saves it; an empty one goes back to quick tunnels.
      if (p === "/api/tunnel/domain" && post) {
        const err = await tunnel.setDomain(String(body.hostname ?? ""), String(body.name || tunnelDomain()?.name || "harmonia"), (hostname, name) => {
          const r = saveSettings({ tunnelHostname: hostname, tunnelName: hostname && name !== "harmonia" ? name : "" });
          return "error" in r ? r.error : undefined;
        });
        return err ? json({ error: err, ...tunnel.status() }, 400) : json(tunnel.status());
      }

      // ----- Phones (phones.ts): the panel here at the Mac, and what a paired phone asks for itself (phone-api.ts) -----
      if (phone && p.startsWith("/api/mobile/")) {
        const r = phoneApi(phone.device, req.method, url, body, { phones, sessions: () => team.sessions(), clock: chatClock, apns: () => !!apnsConfig() });
        return r ? json(r.data, r.status) : json({ error: "not found" }, 404);
      }
      if (p === "/api/mobile" && !post) return json(phones.view());
      const mo = p.match(/^\/api\/mobile\/(on|tunnel|pair\/start|pair\/cancel)$/);
      if (mo && post) {
        let err: string | undefined;
        if (mo[1] === "pair/start") err = phones.startPairing();
        else if (mo[1] === "pair/cancel") phones.cancelPairing();
        else {
          const r = saveSettings({ [mo[1] === "on" ? "mobileOn" : "mobileTunnel"]: body.on === true ? true : null });
          err = "error" in r ? r.error : await phones.sync();
        }
        return err ? json({ error: err, ...phones.view() }, 400) : json(phones.view());
      }
      const md = p.match(/^\/api\/mobile\/devices\/([0-9a-f]{8})\/(delete|test)$/);
      if (md && post) {
        const d = phones.find(md[1]);
        if (!d) return json({ error: "No such phone." }, 404);
        if (md[2] === "delete") return (phones.remove(d.id), json(phones.view()));
        const err = await pushes.test(d);
        return err ? json({ error: err }, 400) : json({ ok: true });
      }

      // ----- Slack -----
      const slackState = () => ({ slack: slack.status(), links: slack.linkViews() });
      if (p === "/api/slack" && !post) return json(slackState());
      const sa = p.match(/^\/api\/slack\/(connect|enabled|remove|repair|unlink|check)$/);
      if (sa && post) {
        let err: string | undefined;
        try {
          if (sa[1] === "connect") err = await slack.connectApp(String(body.botToken ?? ""), String(body.appToken ?? ""));
          else if (sa[1] === "enabled") err = slack.setEnabled(Boolean(body.enabled));
          else if (sa[1] === "repair") err = slack.repair();
          else if (sa[1] === "unlink") err = slack.unlink(String(body.conversationId ?? ""));
          else if (sa[1] === "check") err = await slack.checkScopes();
          else err = await slack.remove();
        } catch (e) {
          err = (e as Error).message;
        }
        return err ? json({ error: err, ...slackState() }, 400) : json(slackState());
      }
      // The teammates' own Slack apps: make them (with a configuration token), connect one (its bot token), forget one,
      // and let you DM one (its app-level token), or stop.
      const sm = p.match(/^\/api\/slack\/teammates\/(make|connect|forget|dms|dms-off)$/);
      if (sm && post) {
        let err: string | undefined;
        try {
          const icons = body.icons && typeof body.icons === "object" ? Object.fromEntries(Object.entries(body.icons).map(([k, v]) => [k, String(v)])) : {};
          if (sm[1] === "make") err = await slack.makeMateApps(String(body.configToken ?? ""), icons);
          else if (sm[1] === "connect") err = await slack.connectMate(String(body.id ?? ""), String(body.botToken ?? ""));
          else if (sm[1] === "dms") err = await slack.connectMateDms(String(body.id ?? ""), String(body.appToken ?? ""));
          else if (sm[1] === "dms-off") err = await slack.stopMateDms(String(body.id ?? ""));
          else err = await slack.forgetMate(String(body.id ?? ""));
        } catch (e) {
          err = (e as Error).message;
        }
        return err ? json({ error: err, ...slackState() }, 400) : json(slackState());
      }

      // Your Claude projects (projects.ts), offered as a new channel's folder.
      if (p === "/api/projects") return json(claudeProjects());

      // The New channel box checks its folder as you type.
      if (p === "/api/folder-check" && post) {
        const path = String(body.path ?? "").trim();
        if (phone && !offered(path)) return json({ exists: false });
        return json({ exists: !!path && existsSync(path) && statSync(path).isDirectory() });
      }
      if (p === "/api/channels" && post) {
        const name = String(body.name ?? "").trim();
        const cwd = String(body.cwd ?? "").trim() || DEFAULT_CWD;
        if (!name) return json({ error: "Give the channel a name." }, 400);
        if (phone && !offered(cwd)) return json({ error: "From a phone, a channel can work in Harmonia's default folder, one of your Claude projects, or a folder another channel works in. For another folder, make it on the Mac." }, 403);
        if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return json({ error: `No such folder: ${cwd}` }, 400);
        return json(newChannel(name, cwd));
      }

      // Your DM with a teammate: made the first time you open it.
      const dm = p.match(/^\/api\/dms\/([a-z0-9_-]+)$/);
      if (dm && post) {
        if (!teammate(dm[1])) return json({ error: "No such teammate." }, 404);
        let ch = dmOf(dm[1]);
        if (!ch) {
          ch = createChannel(`dm ${dm[1]}`, DEFAULT_CWD, dm[1]);
          broadcast({ type: "channel", channel: ch });
          slack.channelAdded(ch); // linked to your Slack DM with the teammate's own app, when it takes DMs
        }
        return json(ch);
      }

      // ----- Teammate settings -----
      const a = p.match(/^\/api\/agents\/([a-z0-9_-]+)(?:\/memories\/([^/]+)|\/(open-session|reset-session))?$/);
      if (a) {
        const id = a[1];
        if (!teammate(id)) return json({ error: "No such teammate." }, 404);
        if (a[3] === "open-session" && post) {
          const sid = team.sessions().find((s) => s.agentId === id)?.sessionId;
          if (!sid || !UUID.test(sid)) return json({ error: "No session yet: it starts on the first message to them." }, 404);
          const r = await openInClaude(sid);
          return r.code === 0 ? json({ ok: true }) : json({ error: "Couldn't open the Claude app." }, 500);
        }
        if (a[3] === "reset-session" && post) {
          const err = team.resetSession(id);
          return err ? json({ error: err }, 409) : json(agentDetails(id));
        }
        if (a[3]) return json({ error: "not found" }, 404);
        const file = a[2] && decodeURIComponent(a[2]);
        if (file !== undefined) {
          if (!validMemoryName(file)) return json({ error: "Memory files are named like notes.md." }, 400);
          if (!post) {
            try {
              return json({ name: file, content: readMemory(id, file) });
            } catch {
              return json({ error: "No such memory." }, 404);
            }
          }
          if (body.delete) deleteMemory(id, file);
          else writeMemory(id, file, String(body.content ?? ""));
          return json(agentDetails(id));
        }
        if (!post) return json(agentDetails(id));
        const profile = {
          ...(body.name !== undefined && { name: String(body.name).trim() }),
          ...(body.avatar !== undefined && { avatar: String(body.avatar) }),
          ...(body.role !== undefined && { role: String(body.role) }),
          ...(body.color !== undefined && { color: String(body.color) }),
          ...(body.chatModel !== undefined && { chatModel: String(body.chatModel) }),
          ...(body.chatEffort !== undefined && { chatEffort: String(body.chatEffort) }),
          ...(body.routing !== undefined && { routing: String(body.routing) }),
        };
        const err =
          (Object.keys(profile).length ? updateTeammate(id, profile) : undefined) ??
          writeAgent(id, {
            ...(body.model !== undefined && { model: String(body.model) }),
            ...(body.effort !== undefined && { effort: String(body.effort) }),
            ...(body.instructions !== undefined && { instructions: String(body.instructions) }),
          });
        if (err) return json({ error: err }, 400);
        broadcast({ type: "roster", roster: ROSTER });
        return json(agentDetails(id));
      }

      // ----- Channels -----
      // A file on a message: shown (a picture), opened in its app, or shown in the Finder.
      const f = p.match(/^\/api\/channels\/([^/]+)\/files\/([0-9a-f]{12})(?:\/(open|reveal))?$/);
      const fch = f && channels.get(f[1]);
      if (f) {
        const file = fch && findAttachment(fch.id, messages.get(fch.id) ?? [], f[2]);
        const path = file && attachmentPath(fch!.id, file);
        if (!file || !path || !existsSync(path)) return json({ error: "That file is gone." }, 404);
        if (!f[3] && !post) return serveFile(path, file.name, file.type);
        if (!f[3] || !post) return json({ error: "not found" }, 404);
        const r = await (f[3] === "reveal" ? revealPath(path) : openPath(path));
        return r.code === 0 ? json({ ok: true }) : json({ error: `Couldn't open ${file.name}.` }, 500);
      }

      // A job's transcript, read from its Claude Code session file: what the page asks for is a channel, a job (both
      // looked up here) and byte offsets, never a path.
      const tr = p.match(/^\/api\/channels\/([^/]+)\/jobs\/([^/]+)\/transcript$/);
      if (tr && !post) {
        const tch = channels.get(tr[1]);
        const job = tch && /^j\d+$/.test(tr[2]) ? tch.jobs.find((j) => j.id === tr[2]) : undefined;
        if (!tch || !job) return json({ error: "No such job." }, 404);
        const num = (name: string) => {
          const v = url.searchParams.get(name);
          return v === null ? undefined : /^\d{1,15}$/.test(v) ? Number(v) : NaN;
        };
        const after = num("after");
        const before = num("before");
        const sub = url.searchParams.get("sub");
        if (Number.isNaN(after) || Number.isNaN(before)) return json({ error: "after and before are byte offsets." }, 400);
        // The status is read before the file: a page that is told the job ended has then been given all of it.
        const who = teammate(job.agentId);
        const info = { status: job.status, job: { id: job.id, title: job.title, agent: who && { name: who.name, color: who.color } } };
        const main = sessionFile(tch.cwd, job.sessionId);
        const file = main && (sub === null ? main : subagentFile(main, sub));
        const none = { entries: [], offset: 0, start: 0, size: 0, missing: true as const };
        // A file that goes away or can't be read between the lookup and the read is a page too, not a 500.
        const page = file ? await readTranscript(file, after, before, sub !== null).then((r) => ({ ...r, subs: subagents(main!) }), () => ({ ...none, unreadable: true as const })) : none;
        return Response.json({ ...page, ...info }, { headers: { "cache-control": "no-store" } });
      }

      const m = p.match(/^\/api\/channels\/([^/]+)\/(messages|stop|stop-job|permission|permission-mode|tools|open-session|retry|continue|status|task|open-task|open-folder|react|feedback|ask|ask-split|ask-tidy)$/);
      const ch = m && channels.get(m[1]);
      if (!m || !ch) return json({ error: "not found" }, 404);

      if (m[2] === "messages" && !post) return json(messages.get(ch.id) ?? []);
      if (m[2] === "status" && post) {
        const status = body.status || undefined;
        if (status !== undefined && !CHANNEL_STATUSES.includes(status)) return json({ error: "Unknown status." }, 400);
        const err = setStatus(ch, status);
        return err ? json({ error: err }, 409) : json(ch);
      }
      if (m[2] === "permission-mode" && post) {
        const mode = body.mode || undefined; // empty: back to the default
        if (mode !== undefined && !PERMISSION_MODES.includes(mode)) return json({ error: "Unknown permission mode." }, 400);
        if (mode) ch.permissionMode = mode;
        else delete ch.permissionMode;
        saveChannels();
        return json(ch);
      }
      if (m[2] === "task" && post) {
        const err = team.setTask(ch, String(body.task ?? ""));
        return err ? json({ error: err }, 400) : json(ch);
      }
      if (m[2] === "open-task" && post) {
        // Only the channel's own task link, and only ClickUp, in Chrome (or the default browser without it).
        if (!ch.task || !ch.task.url.startsWith("https://app.clickup.com/")) return json({ error: "This channel has no ClickUp task." }, 404);
        let r = await openInChrome(ch.task.url);
        if (r.code !== 0) r = await openUrl(ch.task.url);
        return r.code === 0 ? json({ ok: true }) : json({ error: "Couldn't open the task." }, 500);
      }
      if (m[2] === "open-folder" && post) {
        if (!existsSync(ch.cwd)) return json({ error: `The folder is gone: ${ch.cwd}` }, 404);
        const r = await openFolder(ch.cwd);
        return r.code === 0 ? json({ ok: true }) : json({ error: "Couldn't open the folder." }, 500);
      }
      // Done (or Reopen) in the "Waiting on you" panel. An archived channel's list can still be cleared.
      // The panel shows an open ask: Mozart splits it into its questions once (an "update" brings them).
      if (m[2] === "ask-split" && post) {
        team.splitAsk(ch, String(body.messageId)).catch(() => {});
        return json({ ok: true });
      }
      // Opening the panel: the conversation may have settled some asks (ask-tidy.ts); the closes arrive as "update"s.
      if (m[2] === "ask-tidy" && post) {
        team.tidyAsks(ch, Array.isArray(body.skip) ? body.skip.map(String) : []).catch(() => {});
        return json({ ok: true });
      }
      if (m[2] === "ask" && post) return team.setAsk(ch, String(body.messageId), body.open === true) ? json({ ok: true }) : json({ error: "That message asks nothing." }, 404);
      if (ch.status === "archived" && post && m[2] !== "open-session") return json({ error: `#${ch.name} is archived. Unarchive it to post.` }, 409);
      if (m[2] === "messages" && post) {
        const text = String(body.text ?? "").trim();
        const files = takeStaged(ch.id, body.files);
        if (typeof files === "string") return json({ error: files }, 400);
        if (!text && !files.length) return json({ error: "empty" }, 400);
        team.userMessage(ch, text, body.replyTo ? String(body.replyTo) : undefined, { files });
        return json({ ok: true });
      }
      // Your emoji on a message, like a teammate's. The same emoji again takes it off.
      if (m[2] === "feedback" && post) {
        const text = String(body.text ?? "").trim();
        if (!text) return json({ error: "Write your feedback first." }, 400);
        if (text.length > 4000) return json({ error: "Feedback is up to 4000 characters." }, 400);
        const err = team.feedback(ch, String(body.messageId ?? ""), text);
        return err ? json({ error: err }, 400) : json({ ok: true });
      }
      if (m[2] === "react" && post) {
        const msg = (messages.get(ch.id) ?? []).find((x) => x.id === String(body.messageId));
        const emoji = String(body.emoji ?? "");
        if (!msg) return json({ error: "No such message." }, 404);
        if (!emoji || emoji.length > 16 || /[\w\s<>]/.test(emoji)) return json({ error: "That isn't an emoji." }, 400);
        const mine = msg.meta?.reactions?.find((x) => x.by === "user");
        setReaction(ch, msg, mine?.emoji === emoji ? undefined : emoji);
        return json({ ok: true });
      }
      if (m[2] === "stop" && post) {
        team.stop(ch, String(body.agentId));
        return json({ ok: true });
      }
      if (m[2] === "permission" && post) {
        const decision = body.decision;
        if (!["once", "always", "denied"].includes(decision)) return json({ error: "bad decision" }, 400);
        team.decide(ch, String(body.messageId), decision);
        return json({ ok: true });
      }
      if (m[2] === "tools" && post) {
        if (!["approved", "denied"].includes(body.decision)) return json({ error: "bad decision" }, 400);
        const err = team.decideTools(ch, String(body.messageId), body.decision);
        return err ? json({ error: err }, 409) : json({ ok: true });
      }
      if (m[2] === "continue" && post) {
        const err = team.continueAfterPause(ch, String(body.messageId));
        return err ? json({ error: err }, 409) : json({ ok: true });
      }
      if (m[2] === "retry" && post) {
        team.retry(ch, String(body.messageId));
        return json({ ok: true });
      }
      if (m[2] === "stop-job" && post) return json({ message: team.stopJob(ch, String(body.jobId)) });
      if (m[2] === "open-session" && post) {
        const err = await openJobSession(ch, String(body.jobId));
        return err ? json({ error: err }, 500) : json({ ok: true });
      }
      return json({ error: "not found" }, 404);
    }

    const file = PUBLIC[p === "/" ? "index.html" : p.slice(1)];
    if (!file) return new Response("not found", { status: 404 });
    if (file.endsWith(".ttf")) return new Response(Bun.file(file), { headers: { "content-type": "font/ttf", "cache-control": "max-age=86400" } });
    const type = file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "text/javascript";
    return new Response(Bun.file(file), { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "no-cache" } });
  },
};

Bun.serve<Socket>({ port: PORT, hostname: "127.0.0.1", idleTimeout: 0, development: false, error: plainError, websocket: app.websocket, fetch: (req, server) => app.fetch(req, server, LOCAL) });
void phones.sync();

console.log(`Harmonia on http://localhost:${PORT}${setting("STUB") ? " (stub teammates)" : ""}`);
