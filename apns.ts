// Sends one push to an iPhone through Apple's servers (APNs), signed with the developer's own push key. Nothing here
// decides what to send or to whom: phones.ts does. The key and the token made from it are never logged or returned.
import { createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import http2, { type ClientHttp2Session } from "node:http2";
import { homedir } from "node:os";
import { join } from "node:path";
import { setting } from "./env";
import { liveSettings } from "./setup";

export type ApnsConfig = { keyFile: string; keyId: string; teamId: string };
/** `status` is 0 when Apple never answered (no key, no network): `reason` is then a plain sentence, else Apple's word. */
export type ApnsResult = { ok: true } | { ok: false; status: number; reason: string; gone: boolean };

/** The push key in settings.json, read on every call so a change needs no restart. Undefined until all three are set. */
export function apnsConfig(): ApnsConfig | undefined {
  const s = liveSettings();
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const [keyFile, keyId, teamId] = [text(s.apnsKeyFile), text(s.apnsKeyId), text(s.apnsTeamId)];
  if (!keyFile || !keyId || !teamId) return;
  return { keyFile: keyFile.startsWith("~/") ? join(homedir(), keyFile.slice(2)) : keyFile, keyId, teamId };
}

// ---------- the provider token ----------

// Apple refuses a token older than an hour, and refuses new ones made more often than every 20 minutes.
const TOKEN_MS = 50 * 60_000;
let cached: { for: string; jwt: string; at: number } | undefined;

/** An error whose message is ready to show: it names the file, never what's in it. */
class KeyError extends Error {}

function providerToken(c: ApnsConfig): string {
  let key: KeyObject;
  let id: string;
  try {
    // The file's time is part of the cache's name, so replacing a wrong key under the same path works at once.
    id = JSON.stringify([c, statSync(c.keyFile).mtimeMs]);
  } catch {
    throw new KeyError(`There's no Apple push key at ${c.keyFile}.`);
  }
  const age = cached ? Date.now() - cached.at : 0;
  if (cached?.for === id && age >= 0 && age < TOKEN_MS) return cached.jwt;
  let pem: string;
  try {
    pem = readFileSync(c.keyFile, "utf8");
  } catch {
    throw new KeyError(`The Apple push key at ${c.keyFile} can't be read.`);
  }
  try {
    key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error();
  } catch {
    throw new KeyError(`${c.keyFile} isn't an Apple push key (an AuthKey_….p8 file).`);
  }
  const at = Date.now();
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${part({ alg: "ES256", kid: c.keyId })}.${part({ iss: c.teamId, iat: Math.floor(at / 1000) })}`;
  // A JWT wants the signature as two plain numbers side by side, not the DER form node gives by default.
  const jwt = `${body}.${sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  cached = { for: id, jwt, at };
  return jwt;
}

// ---------- the connection ----------

// Apple only speaks HTTP/2, and wants one connection kept for a burst of pushes. An idle one is dropped after a
// minute: a Mac that slept or changed networks would otherwise send its next push into a dead connection.
const IDLE_MS = 60_000;
const ANSWER_MS = 15_000;
type Line = {
  session: ClientHttp2Session;
  usedAt: number;
  busy: number;
  answered: boolean;
  first?: Promise<Answer>; // the push that opened it
  why?: string; // what broke it
  timer?: ReturnType<typeof setTimeout>;
};
const lines = new Map<string, Line>();

function drop(host: string, line: Line) {
  clearTimeout(line.timer);
  if (lines.get(host) === line) lines.delete(host);
}

function lineTo(host: string): Line {
  const old = lines.get(host);
  if (old && !old.session.closed && !old.session.destroyed && (old.busy || Date.now() - old.usedAt < IDLE_MS)) return old;
  if (old) (drop(host, old), old.session.destroy());
  // Tests point HARMONIA_APNS_HOST at a server of their own, and HARMONIA_APNS_CA at the certificate it uses.
  const ca = setting("APNS_HOST") && setting("APNS_CA");
  const session = http2.connect(`https://${host}`, ca ? { ca: readFileSync(ca) } : {});
  const line: Line = { session, usedAt: Date.now(), busy: 0, answered: false };
  // Without a listener an error here would take the server down; the requests on the connection report it themselves.
  session.on("error", (e) => ((line.why = e.message), drop(host, line)));
  session.on("goaway", () => drop(host, line));
  session.on("close", () => drop(host, line));
  lines.set(host, line);
  return line;
}

type Answer = { status: number; body: string };
/** The connection went away before Apple answered. `reused`: it had worked before, so a fresh one is worth a try. */
class LostLine extends Error {
  constructor(readonly reused: boolean, why: string) {
    super(why);
  }
}

/**
 * Posts one push. A new connection carries only its first push until that one is answered: Apple allows one at a time
 * until it has seen a good token, and Bun only knows the limit once the server has told it (more are refused before
 * that, and queued after it). If the first one gets no answer, the ones waiting behind it fail with it.
 */
async function post(host: string, headers: Record<string, string>, body: string): Promise<Answer> {
  let line = lineTo(host);
  while (!line.answered && line.first) {
    await line.first;
    line = lineTo(host);
  }
  const sent = postOn(host, line, headers, body);
  line.first ??= sent;
  return sent;
}

function postOn(host: string, line: Line, headers: Record<string, string>, body: string): Promise<Answer> {
  const reused = line.answered;
  line.busy++;
  clearTimeout(line.timer);
  return new Promise<Answer>((resolve, reject) => {
    let status = 0;
    let text = "";
    const lost = (e?: Error) => reject(new LostLine(reused, line.why || e?.message || "the connection closed"));
    const giveUp = setTimeout(() => {
      reject(new LostLine(false, "no answer in time"));
      drop(host, line);
      line.session.destroy();
    }, ANSWER_MS);
    const done = () => clearTimeout(giveUp);
    try {
      const req = line.session.request({ ":method": "POST", ...headers });
      req.setEncoding("utf8");
      req.on("response", (h) => {
        status = Number(h[":status"]);
        line.answered = true;
      });
      req.on("data", (d) => (text += d));
      req.on("end", () => (done(), status ? resolve({ status, body: text }) : lost()));
      req.on("error", (e) => (done(), status ? resolve({ status, body: text }) : lost(e)));
      req.on("close", () => (done(), status ? resolve({ status, body: text }) : lost()));
      req.end(body);
    } catch (e) {
      done();
      lost(e as Error);
    }
  }).finally(() => {
    line.busy--;
    line.usedAt = Date.now();
    if (line.busy) return;
    if (lines.get(host) !== line) line.session.close(); // Apple said goodbye, and this was the last push on it
    else {
      line.timer = setTimeout(() => (drop(host, line), line.session.close()), IDLE_MS);
      line.timer.unref?.();
    }
  });
}

// ---------- one push ----------

const GONE = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"]);
const failed = (status: number, reason: string): ApnsResult => ({ ok: false, status, reason, gone: status === 410 || GONE.has(reason) });

/**
 * Sends one push and says how it went; it never throws. `expiresAt` is in milliseconds since 1970, like every time in
 * Harmonia: after it Apple stops trying to deliver. Without it, Apple decides.
 */
export async function sendPush(
  to: { token: string; env: "sandbox" | "production"; topic: string },
  payload: object,
  opts: { pushType?: "alert" | "background"; collapseId?: string; priority?: 5 | 10; expiresAt?: number } = {},
): Promise<ApnsResult> {
  const config = apnsConfig();
  if (!config) return failed(0, "No Apple push key is set up.");
  if (!/^[0-9a-f]+$/i.test(to.token)) return failed(400, "BadDeviceToken"); // it becomes part of the address
  const host = setting("APNS_HOST") ?? (to.env === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com");
  const pushType = opts.pushType ?? "alert";
  const headers: Record<string, string> = {
    ":path": `/3/device/${to.token}`,
    "content-type": "application/json",
    "apns-topic": to.topic,
    "apns-push-type": pushType,
    // Apple refuses a background push sent at 10.
    "apns-priority": String(opts.priority ?? (pushType === "background" ? 5 : 10)),
  };
  // Apple takes at most 64 bytes here; a longer id is replaced by its hash, which is just as unique.
  if (opts.collapseId) headers["apns-collapse-id"] = Buffer.byteLength(opts.collapseId) > 64 ? createHash("sha256").update(opts.collapseId).digest("hex") : opts.collapseId;
  if (opts.expiresAt !== undefined) headers["apns-expiration"] = String(Math.floor(opts.expiresAt / 1000));
  const body = JSON.stringify(payload);
  for (let retry = false; ; retry = true) {
    try {
      const jwt = providerToken(config);
      const r = await post(host, { ...headers, authorization: `bearer ${jwt}` }, body);
      if (r.status === 200) return { ok: true };
      let reason = "";
      try {
        reason = String(JSON.parse(r.body).reason ?? "");
      } catch {}
      // The computer's clock may have jumped since the token was made: one fresh token is worth a try.
      if (reason === "ExpiredProviderToken" && !retry) {
        if (cached?.jwt === jwt) cached = undefined;
        continue;
      }
      return failed(r.status, reason || `HTTP ${r.status}`);
    } catch (e) {
      if (e instanceof KeyError) return failed(0, e.message);
      if (e instanceof LostLine && e.reused && !retry) continue;
      return failed(0, `Couldn't reach Apple's push server (${(e as Error).message}).`);
    }
  }
}

/** Closes the connections to Apple, for a clean end (and for tests). Pushes that were under way fail; a later one reconnects. */
export function closePushes() {
  for (const [host, line] of lines) (drop(host, line), line.session.destroy());
}
