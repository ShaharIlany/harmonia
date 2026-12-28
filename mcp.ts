// Harmonia's MCP endpoint (/mcp, Streamable HTTP): an outside Claude acts in the chat as one of your senders
// (senders.ts). It's meant to be reached through a tunnel, so every request needs a sender's bearer token. Stateless:
// each request gets its own server and transport, and nothing is kept between them.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { line } from "./lines";
import { senderForToken, type Sender } from "./senders";
import { CHANNEL_NAME, CHANNEL_NAME_ERROR, channels, messages, type Channel } from "./store";

export type McpDeps = {
  /** Posts as the sender, the way a message typed in the app is posted (routing, @mentions, Slack). */
  post: (ch: Channel, text: string, sender: { id: string; name: string }) => void;
  create: (name: string, cwd: string) => Channel;
  archive: (ch: Channel) => string | undefined;
  defaultCwd: string;
  /** A sender got in: Harmonia is in use, so an update waits. */
  used: () => void;
};

// DMs are between you and one teammate: no sender sees or writes in them.
const reachable = () => [...channels.values()].filter((c) => !c.dm);

/** A channel by id, or by name (with or without #). By name, a channel that isn't archived wins. Never a DM. */
function findChannel(ref: string): Channel | undefined {
  const name = ref.trim().replace(/^#/, "").toLowerCase();
  const all = reachable();
  return all.find((c) => c.id === ref.trim()) ?? all.find((c) => c.name === name && c.status !== "archived") ?? all.find((c) => c.name === name);
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError && { isError }) });
const noChannel = (ref: string) => text(`No channel "${ref}". list_channels shows them.`, true);
const label = (c: Channel) => `#${c.name}`;

function server(sender: Sender, deps: McpDeps): McpServer {
  const s = new McpServer({ name: "harmonia", version: "1.0.0" });

  s.registerTool(
    "list_channels",
    {
      description: "Lists Harmonia's channels (not your DMs with teammates): id, name, status, working folder and when the last message was written.",
      inputSchema: { include_archived: z.boolean().optional().describe("Also list archived channels. Default false.") },
      annotations: { readOnlyHint: true },
    },
    async ({ include_archived }) => {
      const list = reachable()
        .filter((c) => include_archived || c.status !== "archived")
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((c) => {
          const last = (messages.get(c.id) ?? []).at(-1);
          return { id: c.id, name: label(c), status: c.status ?? "active", folder: c.cwd, lastMessageAt: last ? new Date(last.ts).toISOString() : null };
        });
      return text(JSON.stringify(list, null, 1));
    },
  );

  s.registerTool(
    "read_channel",
    {
      description: "Reads a channel's recent messages, oldest first, one per line: [time] who: text.",
      inputSchema: {
        channel: z.string().describe("The channel's id or name."),
        limit: z.number().int().min(1).max(200).optional().describe("How many of the latest messages. Default 30."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ channel, limit }) => {
      const ch = findChannel(channel);
      if (!ch) return noChannel(channel);
      const recent = (messages.get(ch.id) ?? []).filter((m) => !m.meta?.interim).slice(-(limit ?? 30));
      return text(recent.length ? `${label(ch)}\n${recent.map((m) => line(m)).join("\n")}` : `${label(ch)} has no messages yet.`);
    },
  );

  s.registerTool(
    "send_message",
    {
      description: `Posts a message in a channel as "${sender.name}". It works like a message typed in Harmonia: @Name (or "Name, …" at the start) wakes that teammate, otherwise the channel's coordinator decides who answers.`,
      inputSchema: { channel: z.string().describe("The channel's id or name."), text: z.string().min(1).max(20000).describe("The message (Markdown).") },
    },
    async ({ channel, text: body }) => {
      const ch = findChannel(channel);
      if (!ch) return noChannel(channel);
      if (ch.status === "archived") return text(`${label(ch)} is archived: nothing can be posted there.`, true);
      if (!body.trim()) return text("The message is empty.", true);
      deps.post(ch, body.trim(), { id: sender.id, name: sender.name });
      return text(`Posted in ${label(ch)} (channel id ${ch.id}). Replies show up in read_channel.`);
    },
  );

  s.registerTool(
    "create_channel",
    {
      description: "Makes a new channel. The teammates' jobs in it work in its folder: Harmonia's default working folder, or one an existing channel already works in.",
      inputSchema: {
        name: z.string().min(1).max(80).describe("The channel's name, in English: letters, numbers, spaces and punctuation."),
        folder: z.string().optional().describe("The working folder: Harmonia's default one (the default) or another channel's (list_channels shows them)."),
      },
    },
    async ({ name, folder }) => {
      const cwd = folder?.trim() ? resolve(folder.trim()) : deps.defaultCwd;
      // The teammates' jobs work in this folder, so a sender only gets the folders you already gave them.
      const allowed = new Set([deps.defaultCwd, ...reachable().map((c) => c.cwd)].map((f) => resolve(f)));
      if (!allowed.has(cwd)) return text(`A channel made here can only work in Harmonia's default folder (${deps.defaultCwd}) or in a folder another channel works in. Make it in Harmonia to use ${cwd}.`, true);
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return text(`No such folder: ${cwd}`, true);
      if (!CHANNEL_NAME.test(name.trim())) return text(CHANNEL_NAME_ERROR, true);
      const ch = deps.create(name.trim(), cwd);
      return text(`Made #${ch.name} (channel id ${ch.id}), working in ${cwd}.`);
    },
  );

  s.registerTool(
    "archive_channel",
    {
      description: "Archives a channel: it becomes read-only and nobody is woken in it. Refused while a teammate or job is still working there.",
      inputSchema: { channel: z.string().describe("The channel's id or name.") },
      annotations: { destructiveHint: true },
    },
    async ({ channel }) => {
      const ch = findChannel(channel);
      if (!ch) return noChannel(channel);
      if (ch.status === "archived") return text(`${label(ch)} is archived already.`);
      const err = deps.archive(ch);
      return err ? text(err, true) : text(`Archived ${label(ch)}.`);
    },
  );
  return s;
}

/** Answers a request to /mcp: 401 without a sender's token, else the MCP exchange. */
export async function handleMcp(req: Request, deps: McpDeps): Promise<Response> {
  const auth = req.headers.get("authorization") ?? "";
  const sender = /^Bearer\s+\S+$/i.test(auth) ? senderForToken(auth.replace(/^Bearer\s+/i, "").trim()) : undefined;
  if (!sender)
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized: send a Harmonia sender's token as Authorization: Bearer <token>." }, id: null },
      { status: 401, headers: { "www-authenticate": 'Bearer realm="harmonia"' } },
    );
  deps.used();
  // Nothing is ever sent unasked and there are no sessions, so there's no stream to open (GET) or session to end (DELETE).
  if (req.method !== "POST") return new Response("Harmonia's MCP endpoint takes POST only.", { status: 405, headers: { allow: "POST" } });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const s = server(sender, deps);
  await s.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // With JSON responses the answer is complete once it's returned, so this request's server can go.
    void s.close();
  }
}
