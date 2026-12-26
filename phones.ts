// Phones: the iOS app, paired with this Harmonia. The page and its API trust whoever calls them from this computer
// (server.ts), and the teammates behind them edit files and run commands, so nothing here is on until you turn phone
// access on. Then a second listener answers on the local network (behind phone-door.ts, which keeps strangers from using
// up what the Mac's own page needs), and it only lets a paired phone through: each has a
// token of its own, made when you pair it and kept here as a SHA-256 (devices.json), the way senders.ts keeps its tokens.
//
// Who is calling is decided by which listener a request came in on and by its token. It is never decided by anything a
// request says about itself (its Host, its Origin, an address in a header), because a caller on the network can write
// whatever it likes there.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { isIP } from "node:net";
import { join } from "node:path";
import type { Server, ServerWebSocket, Subprocess, WebSocketHandler } from "bun";
import { DATA } from "./paths";
import { Door, type DoorLimits } from "./phone-door";
import { plainError } from "./plain-error";
import { isMac } from "./platform";
import { qrSvg } from "./qr";
import { TIED } from "./tunnel";

export type PushTarget = { token: string; env: "sandbox" | "production"; topic: string };
export type NotifyLevel = "all" | "mentions" | "off";
export type Device = {
  id: string;
  name: string;
  platform: string;
  model?: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt?: number;
  push?: PushTarget; // where Apple delivers its notifications
  notify?: NotifyLevel; // the page's notification choices on that phone, so pushes follow them
  muted?: string[]; // channel ids
  seen?: Record<string, number>; // channel id → the time of the last message it has read there
};
/** A phone as the Mac's page sees it: never its token's hash, nor its push token. */
export type DeviceView = { id: string; name: string; platform: string; model?: string; createdAt: number; lastSeenAt?: number; push: boolean; online: boolean };

export type Address = { url: string; kind: "lan" | "tailscale" | "tunnel" };
export type PhonesView = {
  on: boolean;
  port: number;
  addresses: Address[];
  tunnel: boolean;
  devices: DeviceView[];
  apns: { configured: boolean };
  pairing: null | { code: string; expiresAt: number; link: string; qr: string };
  error?: string; // why phone access is on but nothing answers (the port is taken)
};

/**
 * Who a request comes from. `local`: the page on this computer (or a program here), which server.ts checks by Host and
 * Origin. `device`: a paired phone, proven by its token. `trusted` says whether the request may change something: the
 * browser adds the cookie by itself, so a request with only the cookie has to come from the page's own address.
 * `still`: whether the phone may still come in, asked again once a request's body is read: that can take minutes, and
 * you may have removed the phone meanwhile.
 */
export type Caller = { kind: "local" } | { kind: "device"; device: Device; cookie: boolean; trusted: boolean; still: () => boolean };
export const LOCAL: Caller = { kind: "local" };

/** What each WebSocket knows about itself. `active`: a phone's page last said it's in front (`{ type: "active", on }`). */
export type Socket = { device?: string; via?: "lan" | "tunnel"; active?: boolean };
/** What came of a request that proved to be a phone's. No `response`: it became a WebSocket. */
export type Entered = { response?: Response };

/** Headers a tunnel or reverse proxy adds to what it forwards. */
export const PROXIED = ["x-forwarded-for", "x-forwarded-host", "forwarded", "cf-connecting-ip", "x-real-ip"];
export const isProxied = (req: Request) => PROXIED.some((h) => req.headers.has(h));

export const DEFAULT_PORT = 4750;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 of them, without I, O, 0 and 1, which look alike
const CODE_LENGTH = 8;
const CODE_MS = 5 * 60_000;
const CODE_TRIES = 5;
/** A pairing request is a few short words. Nobody has proven anything yet when it's read, so it's read up to here. */
const PAIR_BODY = 4096;
const COOKIE = "harmonia_device=";
export const NOT_PAIRED = { error: "This phone isn't paired with this Mac." };

const json = (data: unknown, status = 200, headers?: Record<string, string>) => Response.json(data, { status, headers });
const sha256 = (text: string) => createHash("sha256").update(text).digest();
/** One line of plain text from outside, cut to a length: a phone's name is shown on the page and in the log. */
const words = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

// ---------- What a phone may not do ----------

/**
 * What's only for the Mac, to change and to read: whatever lets another phone or app in, how Harmonia itself is set up,
 * and whatever opens a window on the Mac. A phone that got lost can't use it to stay in after you remove it, and isn't
 * told codes, the names of keys or whose accounts they are. What a phone's page needs of all this is in /api/state
 * (server.ts, stateFor). `path` is the same string server.ts matches its routes with.
 */
export function macOnly(path: string): boolean {
  return (
    /^\/api\/turn(\/|$)/.test(path) || // a chat session's own tools (job-tools.ts), which run on this computer
    path === "/api/mobile" || // it has the open pairing code
    /^\/api\/mobile\/(on|tunnel|pair|devices)(\/|$)/.test(path) ||
    /^\/api\/(settings|setup|restart|update|tunnel|slack)(\/|$)/.test(path) ||
    (/^\/api\/senders(\/|$)/.test(path) && !/^\/api\/senders\/[^/]+\/logo$/.test(path)) || // the logos are next to messages
    path === "/api/cli-auth/login" ||
    /^\/api\/agents\/[^/]+\/open-session$/.test(path) ||
    /^\/api\/channels\/[^/]+\/(open-session|open-task|open-folder)$/.test(path) ||
    /^\/api\/channels\/[^/]+\/files\/[^/]+\/(open|reveal)$/.test(path)
  );
}

// ---------- Addresses ----------

const quad = (ip: string) => ip.replace(/^::ffff:/i, "").split(".").map(Number);
const inRange = (ip: string, base: string, bits: number) => {
  const n = (a: number[]) => ((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0;
  const mask = bits ? (~0 << (32 - bits)) >>> 0 : 0;
  return (n(quad(ip)) & mask) >>> 0 === (n(quad(base)) & mask) >>> 0;
};
/** Tailscale gives its machines addresses in the range set aside for carriers. */
const isTailscale = (ip: string) => inRange(ip, "100.64.0.0", 10);
type Nic = { address: string; netmask: string; family: string; internal: boolean };

/**
 * Whether an address is on a network this computer is on: a private one, Tailscale's, or one of its own subnets. A
 * router that forwards the port to the internet, or a computer with a public address, still answers nobody outside.
 */
export function onLocalNetwork(ip: string | undefined, nics: Record<string, Nic[] | undefined> = networkInterfaces() as any): boolean {
  if (!ip) return false;
  const v4 = ip.replace(/^::ffff:/i, "");
  if (isIP(v4) !== 4) return ip === "::1"; // the listener is IPv4 only
  if ([["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16], ["127.0.0.0", 8], ["100.64.0.0", 10]].some(([b, n]) => inRange(v4, b as string, n as number))) return true;
  return Object.values(nics).some((list) =>
    list?.some((a) => a.family === "IPv4" && inRange(v4, a.address, quad(a.netmask).reduce((n, x) => n + x.toString(2).replace(/0/g, "").length, 0))),
  );
}

/**
 * Whether a Host header is a name only the local network can give out: an address, this computer's own name, or a name
 * no public DNS server answers for. A web page anywhere can point a name of its own at this computer (DNS rebinding) and
 * read what answers without a token; its requests still carry that name here.
 */
export function localName(host: string | null, own = hostname()): boolean {
  if (!host) return false;
  const name = (host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.replace(/:\d+$/, "")).toLowerCase().replace(/\.$/, "");
  return !!isIP(name) || name === own.toLowerCase() || /^[a-z0-9-]+$/.test(name) || /\.(local|lan|home\.arpa|internal|ts\.net)$/.test(name);
}

/** What `scutil` knows a Mac by: its name as you see it, and its name on the local network. */
const scutil = (key: string) => {
  if (!isMac) return "";
  try {
    return Bun.spawnSync(["/usr/sbin/scutil", "--get", key], { stderr: "ignore" }).stdout.toString().trim();
  } catch {
    return "";
  }
};
let macName: string | undefined;
export const computerName = () => (macName ??= scutil("ComputerName") || hostname().replace(/\.(local|lan|home)$/i, "") || "Mac");
let bonjourName: string | undefined;

/** Where a phone can reach this computer, the likeliest first. Its .local name leads: it stays the same when the router
 * gives the Mac another address. Bridges to virtual machines and containers are left out: no phone is on those. */
export function networkAddresses(port: number, nics: Record<string, Nic[] | undefined> = networkInterfaces() as any, local = (bonjourName ??= scutil("LocalHostName"))): Address[] {
  const real = Object.entries(nics)
    .filter(([name]) => !/^(bridge|br-|docker|veth|vmnet|vnic|virbr|awdl|llw|lo)/.test(name))
    .sort(([a], [b]) => Number(!/^(en|eth|wl)/.test(a)) - Number(!/^(en|eth|wl)/.test(b)))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."));
  const url = (host: string) => `http://${host}:${port}`;
  const lan = real.filter((a) => !isTailscale(a.address));
  return [
    ...(local && lan.length ? [{ url: url(`${local}.local`), kind: "lan" as const }] : []),
    ...lan.map((a) => ({ url: url(a.address), kind: "lan" as const })),
    ...real.filter((a) => isTailscale(a.address)).map((a) => ({ url: url(a.address), kind: "tailscale" as const })),
  ];
}

// ---------- Phone access ----------

export type PhonesDeps = {
  /** The page and its API (server.ts), the same ones the Mac's own window gets. */
  handle: (req: Request, server: Server<Socket>, caller: Caller) => Promise<Response | undefined>;
  websocket: WebSocketHandler<Socket>;
  /** From settings.json and the environment, read again each time. */
  settings: () => { on: boolean; port: number; tunnel: boolean };
  user: string;
  version: () => string;
  /** The sidebar tunnel's address, while it's open. */
  tunnelUrl?: () => string | undefined;
  apns?: () => boolean;
  /** Something the Phones panel shows has changed. */
  changed?: () => void;
  // What a test replaces.
  name?: () => string;
  file?: string;
  now?: () => number;
  addresses?: (port: number) => Address[];
  /** The program that advertises the Mac on the local network; "" for none. */
  dnsSd?: string;
  limits?: DoorLimits;
};

export class Phones {
  private file: string;
  private devices: Device[];
  private http?: Server<Socket>; // what answers the phones, on this computer only: the door is in front of it
  private door?: Door;
  private port = 0; // what the settings said when the door opened
  private outside = 0; // the port it's open on; 0 while it isn't
  private syncing: Promise<unknown> = Promise.resolve();
  private bonjour?: Subprocess;
  private error?: string;
  private sockets = new Set<ServerWebSocket<Socket>>();
  private open?: { code: string; expiresAt: number; tries: number; timer: Timer };
  private drawn?: { link: string; qr: string };
  private now: () => number;
  private name: () => string;

  constructor(private deps: PhonesDeps) {
    this.file = deps.file ?? join(DATA, "devices.json");
    this.now = deps.now ?? Date.now;
    this.name = deps.name ?? computerName;
    this.devices = this.load();
  }

  // ----- The paired phones -----

  private load(): Device[] {
    if (!existsSync(this.file)) return [];
    try {
      const all = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(all)) throw new Error("it isn't a list");
      return all.filter((d) => d && typeof d === "object" && typeof d.id === "string");
    } catch (e) {
      console.error(`[phones] ${this.file} can't be read (${(e as Error).message}); no phone gets in until it's fixed or you pair again.`);
      return [];
    }
  }

  private save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.devices, null, 1), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private changed() {
    this.deps.changed?.();
  }

  list = (): readonly Device[] => this.devices;
  find = (id: string) => this.devices.find((d) => d.id === id);

  /** A phone's live connections: its page, open in the app. */
  private live = (id: string) => [...this.sockets].filter((s) => s.data.device === id);
  /** Its page is in front right now, by its own last word: it shows notifications itself then. A phone that was put
   * away keeps its connection until a ping goes unanswered, so being connected alone says nothing. */
  inFront = (id: string) => this.live(id).some((s) => s.data.active === true);

  view(): PhonesView {
    const s = this.deps.settings();
    const addresses = this.addresses();
    return {
      on: s.on,
      port: s.port,
      addresses,
      tunnel: s.tunnel,
      devices: this.devices.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        ...(d.model && { model: d.model }),
        createdAt: d.createdAt,
        ...(d.lastSeenAt && { lastSeenAt: d.lastSeenAt }),
        push: !!d.push && !this.replaced(d),
        online: this.live(d.id).length > 0,
      })),
      apns: { configured: this.deps.apns?.() ?? false },
      pairing: this.pairing(addresses),
      ...(this.error && { error: this.error }),
    };
  }

  private addresses(): Address[] {
    if (!this.outside) return [];
    const s = this.deps.settings();
    const url = s.tunnel ? this.deps.tunnelUrl?.() : undefined;
    return [...(this.deps.addresses ?? networkAddresses)(this.outside), ...(url ? [{ url, kind: "tunnel" as const }] : [])];
  }

  /** Forgets a phone: its token stops working and its open connections end at once. */
  remove(id: string): boolean {
    const i = this.devices.findIndex((d) => d.id === id);
    if (i < 0) return false;
    this.devices.splice(i, 1);
    this.save();
    this.drop((s) => s.data.device === id);
    // Its page has a moment to read why it was closed; then everything it still has open is cut, answered or not.
    setTimeout(() => this.door?.dismiss(id), 500).unref?.();
    this.changed();
    return true;
  }

  /** Where Apple delivers this phone's notifications, or undefined to stop them. Another phone's entry is left alone
   * whatever this one says: with the same target in two entries, each gets its say (PhonePushes). */
  setPush(d: Device, push: PushTarget | undefined) {
    if (push) d.push = push;
    else delete d.push;
    this.save();
    this.changed();
  }

  /**
   * Whether this is an old entry of a phone that was paired again: a later one has the same push target, and this one
   * hasn't been used since. The new pairing has a token of its own, so the old one never comes back, and its choices
   * of what to notify don't count any more.
   */
  replaced = (d: Device): boolean =>
    this.devices.slice(this.devices.indexOf(d) + 1).some((o) => d.push && o.push && targetKey(o.push) === targetKey(d.push) && (d.lastSeenAt ?? 0) <= o.createdAt);

  /** Apple says a push target is gone. Only that very one: a phone may have sent a new one meanwhile, and one that gives
   * another phone's token with the wrong environment mustn't make that phone's go away. */
  forgetPush(push: PushTarget) {
    const gone = this.devices.filter((d) => d.push && targetKey(d.push) === targetKey(push));
    for (const d of gone) delete d.push;
    if (!gone.length) return;
    this.save();
    this.changed();
  }

  setPrefs(d: Device, notify: NotifyLevel, muted: string[]) {
    if (d.notify === notify && JSON.stringify(d.muted ?? []) === JSON.stringify(muted)) return;
    Object.assign(d, { notify, muted });
    this.save();
  }

  /** The phone has read a channel up to `ts`. Never backwards: two of its requests can cross on the way. */
  setSeen(d: Device, channelId: string, ts: number) {
    if ((d.seen?.[channelId] ?? 0) >= ts) return;
    d.seen = { ...d.seen, [channelId]: ts };
    this.save();
  }

  // ----- Pairing -----

  /** Opens a new code; the one before stops working. An error when no phone could reach this computer to use it. */
  startPairing(): string | undefined {
    if (!this.outside) return this.error ?? "Turn phone access on first.";
    this.closePairing();
    // The alphabet has 32 characters, so 5 random bits pick one evenly.
    const code = [...randomBytes(CODE_LENGTH)].map((b) => CODE_CHARS[b & 31]).join("");
    const timer = setTimeout(() => this.cancelPairing(), CODE_MS);
    timer.unref?.();
    this.open = { code, expiresAt: this.now() + CODE_MS, tries: 0, timer };
    this.changed();
  }

  cancelPairing() {
    if (!this.open) return;
    this.closePairing();
    this.changed();
  }

  private closePairing() {
    clearTimeout(this.open?.timer);
    this.open = undefined;
    this.drawn = undefined;
  }

  private isPairing = () => !!this.open && this.now() < this.open.expiresAt;

  private pairing(addresses: Address[]): PhonesView["pairing"] {
    if (!this.open || !this.isPairing()) return null;
    const { code, expiresAt } = this.open;
    // Not URLSearchParams: it writes a space as "+", which a phone's URL parser reads as a plus.
    const link = `harmonia://pair?${[["c", code], ["n", this.name()], ...addresses.map((a) => ["u", a.url])].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
    if (this.drawn?.link !== link) this.drawn = { link, qr: qrSvg(link) };
    return { code, expiresAt, ...this.drawn };
  }

  /** Checks a code. The code is used up by the phone that gets it right, and by the fifth one that gets it wrong. */
  private redeem(typed: string): string | undefined {
    if (!this.open || !this.isPairing()) return "No pairing code is open. On the Mac, open Phones and click Pair a phone.";
    const code = typed.toUpperCase().replace(/[\s-]/g, "");
    if (timingSafeEqual(sha256(code), sha256(this.open.code))) return void this.closePairing();
    if (++this.open.tries < CODE_TRIES) return "That code isn't the one on the Mac. Check it and try again.";
    this.cancelPairing();
    return "That code isn't the one on the Mac. After 5 wrong tries the code is no longer valid: make a new one on the Mac.";
  }

  private async pair(req: Request): Promise<Response> {
    const no = (error: string) => json({ error }, 403);
    // The app sends this itself, so it has no Origin. A web page always has one, and has no business guessing codes.
    if (req.headers.has("origin")) return no("Pair from the Harmonia app, not from a web page.");
    if (!req.headers.get("content-type")?.includes("application/json")) return no("Send the pairing code as JSON.");
    let body: any;
    try {
      body = JSON.parse(await readUpTo(req, PAIR_BODY));
    } catch {}
    if (typeof body?.code !== "string") return no("Send the pairing code as JSON.");
    const err = this.redeem(body.code);
    if (err) return no(err);
    const token = `hmp_${randomBytes(32).toString("base64url")}`;
    const model = words(body.model, 40);
    const d: Device = {
      id: randomBytes(4).toString("hex"),
      name: words(body.name, 60) || "iPhone",
      platform: typeof body.platform === "string" && /^[a-z]{1,16}$/.test(body.platform) ? body.platform : "ios",
      ...(model && { model }),
      tokenHash: sha256(token).toString("hex"),
      createdAt: this.now(),
    };
    this.devices.push(d);
    this.save();
    this.changed();
    return json({ token, device: { id: d.id, name: d.name }, user: this.deps.user, server: this.server() }, 200, { "cache-control": "no-store" });
  }

  server = () => ({ name: this.name(), version: this.deps.version() });

  // ----- Who is calling -----

  private deviceFor(token: string): Device | undefined {
    if (!token) return;
    const h = sha256(token);
    // A hand-edited or cut-off hash would make timingSafeEqual throw, and fail every phone's request: skip it.
    return this.devices.find((x) => {
      const b = Buffer.from(typeof x.tokenHash === "string" ? x.tokenHash : "", "hex");
      return b.length === h.length && timingSafeEqual(b, h);
    });
  }

  /** The paired phone a request proves to be, "none" when it brought no token at all, "bad" when it brought a wrong one. */
  private callerOf(req: Request, via: "lan" | "tunnel"): Extract<Caller, { kind: "device" }> | "none" | "bad" {
    const auth = req.headers.get("authorization");
    const cookies = (req.headers.get("cookie") ?? "").split(";").map((c) => c.trim()).filter((c) => c.startsWith(COOKIE)).map((c) => c.slice(COOKIE.length));
    if (auth === null && !cookies.length) return "none";
    // With a header the cookie isn't looked at: which rules a request falls under mustn't be up for choice.
    const bearer = auth?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
    const device = (auth === null ? cookies : [bearer]).map((t) => this.deviceFor(t)).find((d) => d);
    if (!device) return "bad";
    if (!device.lastSeenAt || this.now() - device.lastSeenAt > 60_000) {
      device.lastSeenAt = this.now();
      this.save();
    }
    const host = req.headers.get("host");
    const origin = req.headers.get("origin");
    // Cookies are shared by every port of a host, so another web server on this Mac counts as the same site to a browser,
    // and SameSite=Strict lets its pages' requests bring the cookie. The Origin has the port in it.
    const own = !!host && (origin === `http://${host}` || (via === "tunnel" && origin === `https://${host}`));
    const still = () => {
      const s = this.deps.settings();
      return s.on && (via === "lan" || s.tunnel) && this.devices.includes(device);
    };
    return { kind: "device", device, cookie: auth === null, trusted: auth !== null || own, still };
  }

  // ----- The ways in -----

  /** Starts, moves or stops the phones' listener, so that it matches the settings. An error if it couldn't start. One at a
   * time: opening the door takes a moment, and two clicks in it mustn't leave two of them. */
  sync(): Promise<string | undefined> {
    const next = this.syncing.then(() => this.match());
    this.syncing = next.catch(() => {});
    return next;
  }

  private async match(): Promise<string | undefined> {
    const s = this.deps.settings();
    if (!s.on || !s.tunnel) this.drop((x) => x.data.via === "tunnel");
    if (!s.on || (this.door && this.port !== s.port)) this.stop();
    this.error = undefined;
    if (s.on && !this.door) {
      this.http = Bun.serve<Socket>({
        port: 0,
        hostname: "127.0.0.1",
        idleTimeout: 30, // between a phone's requests; one that's being answered gets longer (enter)
        development: false,
        error: plainError,
        websocket: this.websocket(),
        fetch: (req, server) => this.fromNetwork(req, server),
      });
      this.door = new Door(this.http.port!, onLocalNetwork, this.deps.limits);
      this.port = s.port;
      try {
        this.outside = await this.door.open(s.port, "0.0.0.0");
        this.advertise(this.outside);
      } catch (e) {
        this.stop();
        this.error = (e as { code?: string }).code === "EADDRINUSE" ? `Port ${s.port} is in use by another program. Set another one in Settings (mobilePort).` : `Phones can't connect: ${(e as Error).message}`;
        console.error(`[phones] ${this.error}`);
      }
    }
    this.changed();
    return this.error;
  }

  /** The WebSocket's side of a listener that phones come in on (this one, and the tunnel's). */
  websocket(): WebSocketHandler<Socket> {
    const shared = this.deps.websocket;
    return {
      ...shared,
      // Bun pings, and closes a connection that doesn't answer for this long: a phone that's asleep or out of range.
      idleTimeout: 30,
      maxPayloadLength: 4096,
      open: (ws) => {
        // Removed, or phone access turned off, between the request and here.
        if (!ws.data.device || !this.find(ws.data.device)) return ws.close();
        this.sockets.add(ws);
        shared.open?.(ws);
        this.changed();
      },
      close: (ws, code, reason) => {
        const known = this.sockets.delete(ws);
        shared.close?.(ws, code, reason);
        if (known) this.changed();
      },
      message: (ws, data) => {
        try {
          const m = JSON.parse(String(data));
          if (m?.type === "active") ws.data.active = m.on === true;
        } catch {}
      },
    };
  }

  /** A request on the phones' own listener. */
  private async fromNetwork(req: Request, server: Server<Socket>): Promise<Response | undefined> {
    const port = server.requestIP(req)?.port;
    // The door knows every connection it passes on, so this is a program on the Mac that found the port behind it.
    if (port === undefined || this.door?.address(port) === undefined) return json({ error: "Phones come in on another port." }, 403);
    const { response } = await this.answer(req, server, port);
    // Until a phone has shown its token, one answer is all a connection is for.
    if (response && !this.door?.knows(port)) response.headers.set("connection", "close");
    return response;
  }

  private async answer(req: Request, server: Server<Socket>, port: number): Promise<Entered> {
    const no = (data: object, status: number) => ({ response: json(data, status) });
    const proxied = isProxied(req);
    if (proxied && !this.deps.settings().tunnel) return no({ error: "Phones reach this Mac directly. To let them in through a tunnel, turn that on under Phones on the Mac." }, 403);
    const path = pathOf(req);
    if (path === undefined) return no({ error: "Bad request." }, 400);
    if (!proxied && ((path === "/mobile/pair" && req.method === "POST") || (path === "/mobile/hello" && req.method === "GET"))) {
      if (!localName(req.headers.get("host"))) return no(BY_ADDRESS, 403);
      return { response: path === "/mobile/pair" ? await this.pair(req) : this.hello() };
    }
    return (await this.enter(req, server, proxied ? "tunnel" : "lan", port)) ?? no(NOT_PAIRED, 401);
  }

  /**
   * A request that came through the sidebar's tunnel and isn't for /mcp. Undefined when it isn't a phone's: the tunnel
   * then answers as it does without phones. The whole internet can knock here, so saying hello and pairing aren't
   * possible through it, only coming in with a token.
   */
  async fromTunnel(req: Request, server: Server<Socket>): Promise<Entered | undefined> {
    const s = this.deps.settings();
    return s.on && s.tunnel ? this.enter(req, server, "tunnel") : undefined;
  }

  /** Lets a paired phone through to the page and its API. Undefined when the request brought no token. `port`: its
   * connection at the door, if it came in there. */
  private async enter(req: Request, server: Server<Socket>, via: "lan" | "tunnel", port?: number): Promise<Entered | undefined> {
    const caller = this.callerOf(req, via);
    if (caller === "none") return;
    const path = pathOf(req);
    if (caller === "bad" || path === undefined) return { response: json(NOT_PAIRED, 401) };
    if (port !== undefined && !this.door?.vouch(port, caller.device.id)) return { response: json({ error: "This phone has too many connections open." }, 503) };
    server.timeout(req, 120); // the tunnel's listener has a shorter one, for /mcp
    if (path === "/mobile/hello" && req.method === "GET") return { response: this.hello() };
    if (path === "/ws") {
      // A web page elsewhere can open a WebSocket to any address, and the browser doesn't stop it from reading.
      if (!caller.trusted) return { response: json({ error: "forbidden" }, 403) };
      return server.upgrade(req, { data: { device: caller.device.id, via } }) ? {} : { response: new Response("upgrade failed", { status: 400 }) };
    }
    if (macOnly(path)) return { response: json({ error: "That's only available on the Mac." }, 403) };
    return { response: await this.deps.handle(req, server, caller) };
  }

  private hello = () => json({ app: "harmonia", ...this.server(), user: this.deps.user, pairing: this.isPairing() }, 200, { "cache-control": "no-store" });

  /** Closes the connections that match. */
  private drop(match: (ws: ServerWebSocket<Socket>) => boolean) {
    for (const ws of [...this.sockets]) if (match(ws)) ws.close(1008, "Phone access ended");
  }

  /** Tells the local network there's a Harmonia here, so the app can list it. It ends with the server (TIED). */
  private advertise(port: number) {
    const bin = this.deps.dnsSd ?? (isMac ? "/usr/bin/dns-sd" : "");
    if (!bin) return;
    try {
      this.bonjour = Bun.spawn(["/bin/sh", "-c", TIED, "sh", bin, "-R", this.name(), "_harmonia._tcp", ".", String(port)], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
    } catch (e) {
      console.error(`[phones] couldn't advertise on the local network: ${(e as Error).message}`);
    }
  }

  /** Phone access off: nothing listens any more, no phone is connected and no code is open. */
  stop() {
    this.closePairing();
    this.drop(() => true);
    this.door?.close();
    this.http?.stop(true);
    this.door = this.http = undefined;
    this.outside = 0;
    this.exit();
  }

  /** For the server's own exit. */
  exit() {
    const b = this.bonjour;
    this.bonjour = undefined;
    if (!b) return;
    try {
      (b.stdin as import("bun").FileSink).end(); // the shell ends dns-sd
    } catch {}
    b.kill();
  }
}

/** A push target as one string, to tell whether two phones' entries mean the same one. */
export const targetKey = (p: PushTarget) => `${p.env} ${p.topic} ${p.token}`;

const BY_ADDRESS = { error: "Use the Mac's IP address or its .local name." };

const pathOf = (req: Request): string | undefined => {
  try {
    return new URL(req.url).pathname;
  } catch {
    return undefined; // no Host header: nothing to answer
  }
};

/** A request's body as text, given up on as soon as it's longer than it may be. */
async function readUpTo(req: Request, max: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (req.body ?? new Blob([]).stream()) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) throw new Error("too long");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
