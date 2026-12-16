// Senders: the outside apps (a Claude client, say) that may post in Harmonia through its MCP endpoint (mcp.ts). Each has
// a name and a logo you pick in Settings, and its own bearer token. Only the token's SHA-256 is kept: the token itself
// is shown once, when it's made.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./paths";

export type Sender = {
  id: string;
  name: string;
  logo?: string; // a data: URL (PNG, JPEG, GIF or WebP)
  tokenHash: string;
  createdAt: number;
  tokenAt: number; // when its current token was made
  lastUsedAt?: number;
};
/** A sender as the page sees it: never its token's hash, and its logo by URL. */
export type SenderView = Omit<Sender, "tokenHash" | "logo"> & { logo?: string };

const FILE = join(DATA, "senders.json");
/** A logo up to this many bytes as a data URL (about 190 KB of picture). */
const MAX_LOGO = 256 * 1024;
// No SVG: a logo is served from this server, and an SVG can carry script.
const LOGO = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/;

const senders: Sender[] = (() => {
  try {
    return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : [];
  } catch (e) {
    console.error(`[senders] ${FILE} can't be read (${(e as Error).message}); no sender can post until it's fixed.`);
    return [];
  }
})();

function save() {
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(senders, null, 1), { mode: 0o600 });
  renameSync(tmp, FILE);
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => `hmn_${randomBytes(32).toString("base64url")}`;

export const senderView = (s: Sender): SenderView => {
  const { tokenHash, logo, ...rest } = s;
  return { ...rest, ...(logo && { logo: `/api/senders/${s.id}/logo` }) };
};
export const listSenders = () => senders.map(senderView);
export const findSender = (id: string) => senders.find((s) => s.id === id);

function checkProfile(name: unknown, logo: unknown): string | undefined {
  if (typeof name !== "string" || !name.trim()) return "Give the sender a name.";
  if (name.trim().length > 60) return "A sender's name is up to 60 characters.";
  if (logo === undefined || logo === null || logo === "") return;
  if (typeof logo !== "string" || !LOGO.test(logo)) return "The logo must be a PNG, JPEG, GIF or WebP picture.";
  if (logo.length > MAX_LOGO) return "That logo is too big: pick a picture under about 190 KB.";
}

/** A new sender, and its token: the only time the token is seen. */
export function createSender(name: unknown, logo: unknown): { error: string } | { sender: SenderView; token: string } {
  const err = checkProfile(name, logo);
  if (err) return { error: err };
  const token = newToken();
  const s: Sender = { id: crypto.randomUUID().slice(0, 8), name: (name as string).trim(), ...(logo ? { logo: logo as string } : {}), tokenHash: hash(token), createdAt: Date.now(), tokenAt: Date.now() };
  senders.push(s);
  save();
  return { sender: senderView(s), token };
}

/** A new name or logo (`logo: ""` takes it off). */
export function updateSender(id: string, body: { name?: unknown; logo?: unknown }): string | SenderView {
  const s = findSender(id);
  if (!s) return "No such sender.";
  const name = body.name === undefined ? s.name : body.name;
  const logo = body.logo === undefined ? s.logo : body.logo;
  const err = checkProfile(name, logo);
  if (err) return err;
  s.name = (name as string).trim();
  if (logo) s.logo = logo as string;
  else delete s.logo;
  save();
  return senderView(s);
}

/** A new token for the sender; the old one stops working at once. */
export function regenerateToken(id: string): { error: string } | { sender: SenderView; token: string } {
  const s = findSender(id);
  if (!s) return { error: "No such sender." };
  const token = newToken();
  Object.assign(s, { tokenHash: hash(token), tokenAt: Date.now() });
  save();
  return { sender: senderView(s), token };
}

/** Takes the sender away, and its token with it. Its messages keep its name. */
export function deleteSender(id: string): boolean {
  const i = senders.findIndex((s) => s.id === id);
  if (i < 0) return false;
  senders.splice(i, 1);
  save();
  return true;
}

/** The sender a bearer token belongs to, if any. */
export function senderForToken(token: string): Sender | undefined {
  if (!token) return;
  const h = Buffer.from(hash(token), "hex");
  // A hand-edited or cut-off hash would make timingSafeEqual throw, and fail every sender's request: skip it.
  const s = senders.find((x) => {
    const b = Buffer.from(typeof x.tokenHash === "string" ? x.tokenHash : "", "hex");
    return b.length === h.length && timingSafeEqual(b, h);
  });
  if (s && (!s.lastUsedAt || Date.now() - s.lastUsedAt > 60_000)) {
    s.lastUsedAt = Date.now();
    save();
  }
  return s;
}

/** A sender's logo as a picture, for the page. */
export function senderLogo(id: string): { type: string; bytes: Buffer } | undefined {
  const m = findSender(id)?.logo?.match(/^data:(image\/[a-z]+);base64,(.*)$/);
  return m ? { type: m[1], bytes: Buffer.from(m[2], "base64") } : undefined;
}
