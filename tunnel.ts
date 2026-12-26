// A Cloudflare tunnel, started and stopped from the sidebar, so an outside Claude can reach /mcp (mcp.ts) without
// setting one up by hand. By default a quick tunnel, whose address changes every time. After "Login with Cloudflare" and
// a hostname on one of your domains (settings tunnelHostname), a named tunnel with that fixed address instead.
// It runs the cloudflared program; nothing is added to Harmonia for it. cloudflared doesn't
// forward to Harmonia's own port: it gets a listener of its own, on a port of its own, that answers /mcp and nothing
// else, so the page, its API and its WebSocket can't be reached through the tunnel. The one exception is a paired phone
// with its token, once you've let phones in through the tunnel (phones.ts, fromTunnel).
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Server, Subprocess, WebSocketHandler } from "bun";
import type { Entered, Socket } from "./phones";
import { plainError } from "./plain-error";

export type TunnelState = {
  state: "off" | "starting" | "on" | "failed";
  installed: boolean;
  url?: string; // https://<name>.trycloudflare.com, or https://<your hostname>
  mcpUrl?: string; // the same with /mcp
  detail?: string; // why it failed or stopped
  loggedIn: boolean; // cloudflared has a login certificate for one of your Cloudflare domains
  login?: "waiting" | "failed"; // "Login with Cloudflare" is open in the browser, or ended without a certificate
  loginUrl?: string; // the page it opened, for when the browser didn't
  loginDetail?: string; // why a login failed
  hostname?: string; // the fixed address's hostname, when one is set up
};
type View = Pick<TunnelState, "state" | "url" | "mcpUrl" | "detail">;
/** The fixed address from settings: the hostname and the name of the tunnel behind it. */
export type Domain = { hostname: string; name: string };

export const INSTALL_HINT = "brew install cloudflared";
/** How long "Login with Cloudflare" waits for the browser page to be finished. */
const LOGIN_TIMEOUT = 300_000;
const HOSTNAME_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
/** How long cloudflared gets to name its address (a quick tunnel) or to connect (a named one). It does that in seconds. */
const ADDRESS_MS = 45_000;
/** How long the address then gets to answer. Cloudflare publishes a quick tunnel's name about a minute after cloudflared
 * names it, and a resolver remembers "no such name" for 60 seconds, so 150 seconds sees a name published within a minute
 * and a half. Longer isn't worth it: a name that isn't there by then has mostly never been published, and a new tunnel
 * (below) is likelier to work than waiting on this one. A client that tries the address sooner gets a DNS error (no such
 * name), and once the name exists but the tunnel isn't connected yet, Cloudflare's 502 or 530 page. */
const LIVE_MS = 150_000;
/** Some quick tunnels are never published at all; a new one usually is. */
const TRIES = 3;
const POLL_MS = 3000;
// A quick tunnel's name is words joined by hyphens (seasonal-deck-organisms-sf). The hyphen keeps out the service's own
// address, which cloudflared names when it can't get a tunnel (https://api.trycloudflare.com/tunnel).
const URL_RE = /https:\/\/[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com(?![\w./-])/;
// cloudflared runs under this shell, which ends it when its stdin closes. The server holds the other end, so cloudflared
// goes with the server even when the server is killed or crashes and no exit handler runs. Closing stdin is also how
// the tunnel is stopped. (Windows has no sh: there cloudflared runs on its own, and a crash can leave it behind.)
// A job put in the background gets /dev/null as its stdin, so the watcher reads the server's pipe through fd 3.
export const TIED = `exec 3<&0
"$@" </dev/null 3<&- & c=$!
{ cat <&3 >/dev/null; kill $c 2>/dev/null; } &
exec 3<&-
trap 'kill $c 2>/dev/null' TERM INT
wait $c; s=$?; wait $c 2>/dev/null; exit $s`;

/** The cloudflared program: on the PATH, or where Homebrew puts it (an app started from the Finder has a short PATH). */
function findCloudflared(): string | undefined {
  return Bun.which("cloudflared") ?? ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"].find((p) => existsSync(p));
}

/** Whether a public resolver already knows the name. DNS over HTTPS, not this computer's resolver: that one remembers an
 * answer of "no such name" and would keep saying it after Cloudflare has published the name. Only a hint. */
async function inDns(host: string): Promise<boolean> {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) });
    return ((await r.json()) as { Status?: number }).Status === 0;
  } catch {
    return false;
  }
}

/** Whether a fixed address from settings is one Harmonia would have made: settings.json can be edited by hand, and these
 * words go to cloudflared as arguments. */
export const domainOk = (d: Domain) => HOSTNAME_RE.test(d.hostname) && NAME_RE.test(d.name);

/** cloudflared's login certificate: `cloudflared tunnel login` stores it, and making a tunnel needs it. */
const certFile = () => process.env.TUNNEL_ORIGIN_CERT || join(homedir(), ".cloudflared", "cert.pem");

/** Runs cloudflared to the end: its output and whether it succeeded. */
async function run(bin: string, args: string[]): Promise<{ ok: boolean; out: string; stdout: string }> {
  const p = Bun.spawn([bin, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), 60_000);
  const [o, e, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { ok: code === 0, out: `${o}\n${e}`, stdout: o };
}

/** The status of a request to the address, or 0 when it can't be reached. */
async function statusOf(url: string): Promise<number> {
  try {
    return (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(8000) })).status;
  } catch {
    return 0;
  }
}

/** Whether the address is live: the name is published and a request to /mcp gets through the tunnel to Harmonia, which
 * answers a request without a token with 401. (Cloudflare's own error pages are 502 and 530.) Exported for its test. */
export const liveCheck =
  (dns: (host: string) => Promise<boolean> = inDns, status: (url: string) => Promise<number> = statusOf) =>
  async (host: string): Promise<boolean> =>
    (await dns(host)) && (await status(`https://${host}/mcp`)) === 401;

/** What a test replaces: how the name is looked up, how cloudflared is started, and the timings. */
export type TunnelOptions = {
  published?: (host: string) => Promise<boolean>;
  spawn?: (cmd: string[]) => Subprocess;
  bin?: string;
  addressMs?: number;
  liveMs?: number;
  pollMs?: number;
};

export class Tunnel {
  private child?: Subprocess;
  private listener?: Server<Socket>;
  private view: View = { state: "off" };
  private loginChild?: Subprocess;
  private loginView: Pick<TunnelState, "login" | "loginUrl" | "loginDetail"> = {};

  /** `mcp` answers a request to /mcp; the tunnel's listener serves nothing else, except to a paired phone when you let
   * phones in this way (`phones`, phones.ts: no answer when the request isn't one's). `opts` is what a test replaces;
   * `domain` is the fixed address from settings, if any. */
  constructor(
    private mcp: (req: Request) => Promise<Response>,
    private emit: (t: TunnelState) => void,
    private opts: TunnelOptions = {},
    private domain: () => Domain | undefined = () => undefined,
    private phones?: { fetch: (req: Request, server: Server<Socket>) => Promise<Entered | undefined>; websocket: WebSocketHandler<Socket> },
  ) {}

  status(): TunnelState {
    return { ...this.view, ...this.loginView, installed: !!findCloudflared(), loggedIn: existsSync(certFile()), hostname: this.domain()?.hostname };
  }

  private set(v: View) {
    this.view = v;
    this.emit(this.status());
  }

  /** Starts the tunnel; an error if it can't. Its address comes later, as a change of state. */
  start(): string | undefined {
    if (this.child) return;
    return this.run(1);
  }

  /** One try: a new cloudflared and a new address. A try that ends without a live address starts the next, up to TRIES. */
  private run(attempt: number): string | undefined {
    const bin = this.opts.bin ?? findCloudflared();
    if (!bin) return `cloudflared isn't installed. Install it with: ${INSTALL_HINT}`;
    const domain = this.domain();
    if (domain && !domainOk(domain)) return "The tunnel's domain settings (tunnelHostname, tunnelName) aren't valid. Set the domain again from the Tunnel menu, or clear it.";
    if (domain && !existsSync(certFile())) return "The tunnel's domain is set, but cloudflared isn't logged in to Cloudflare. Log in with Cloudflare again, or clear the domain.";
    const { mcp, phones } = this;
    const listener = Bun.serve<Socket>({
      port: 0,
      hostname: "127.0.0.1",
      development: false,
      error: plainError,
      websocket: phones?.websocket ?? { message: () => {} },
      fetch: async (req, server) => {
        if (new URL(req.url).pathname === "/mcp") return mcp(req);
        const phone = await phones?.fetch(req, server);
        return phone ? phone.response : new Response("Only /mcp is reachable through the tunnel.", { status: 404 });
      },
    });
    const origin = `http://127.0.0.1:${listener.port}`;
    const cmd = domain ? [bin, "tunnel", "--no-autoupdate", "run", "--url", origin, domain.name] : [bin, "tunnel", "--no-autoupdate", "--url", origin];
    const argv = process.platform === "win32" ? cmd : ["/bin/sh", "-c", TIED, "sh", ...cmd];
    let child: Subprocess;
    try {
      child = this.opts.spawn ? this.opts.spawn(argv) : Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    } catch (e) {
      listener.stop(true);
      return `cloudflared couldn't be started: ${(e as Error).message}`;
    }
    this.listener = listener;
    this.child = child;
    this.set({ state: "starting", detail: `Try ${attempt} of ${TRIES}…` });
    let log = "";
    let said = false;
    // This try is over without an address a client can reach: the next one, or the end.
    const giveUp = (why: string) => {
      this.stopChild();
      const err = attempt < TRIES ? this.run(attempt + 1) : why + lastLine(log);
      if (err) this.set({ state: "failed", detail: err });
    };
    // Two clocks: the address first, then its going live.
    let timer = setTimeout(() => {
      if (this.child !== child || this.view.state !== "starting") return;
      giveUp(`cloudflared gave no address in ${(this.opts.addressMs ?? ADDRESS_MS) / 1000} seconds (${TRIES} tries).`);
    }, this.opts.addressMs ?? ADDRESS_MS);
    // cloudflared logs to stderr; read both in case that changes.
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      for await (const chunk of stream) {
        log = (log + dec.decode(chunk)).slice(-4000);
        // A quick tunnel says its address; a named one has the hostname already and says when it's connected.
        const url = domain ? (log.includes("Registered tunnel connection") ? `https://${domain.hostname}` : undefined) : log.match(URL_RE)?.[0];
        if (url && this.child === child && this.view.state === "starting" && !said) {
          said = true; // "on" waits for the address to answer
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (this.child !== child || this.view.state !== "starting") return;
            giveUp(`The tunnel's address wasn't live after ${TRIES} tries of ${(this.opts.liveMs ?? LIVE_MS) / 1000} seconds; start it again.`);
          }, this.opts.liveMs ?? LIVE_MS);
          void this.whenLive(child, url, () => clearTimeout(timer));
        }
      }
    };
    void read(child.stderr as ReadableStream<Uint8Array>).catch(() => {});
    void read(child.stdout as ReadableStream<Uint8Array>).catch(() => {});
    void child.exited.then((code) => {
      clearTimeout(timer);
      if (this.child !== child) return; // stopped on purpose, or this try is already over
      giveUp(`cloudflared stopped (exit ${code}).`);
    });
    return;
  }

  /** Moves to "on" once the address resolves, so the address that's shown is one a client can reach. */
  private async whenLive(child: Subprocess, url: string, done: () => void) {
    const host = new URL(url).hostname;
    const check = this.opts.published ?? liveCheck();
    while (this.child === child && this.view.state === "starting") {
      if (await check(host)) {
        if (this.child !== child || this.view.state !== "starting") return;
        done();
        return this.set({ state: "on", url, mcpUrl: `${url}/mcp` });
      }
      await new Promise((r) => setTimeout(r, this.opts.pollMs ?? POLL_MS));
    }
  }

  stop() {
    this.stopChild();
    this.set({ state: "off" });
  }

  /** "Login with Cloudflare": `cloudflared tunnel login` opens Cloudflare's page in the browser and stores the certificate
   * once you've picked a domain there. Returns at once; the result comes as a change of state. */
  login(): string | undefined {
    if (this.loginChild) return;
    const bin = findCloudflared();
    if (!bin) return `cloudflared isn't installed. Install it with: ${INSTALL_HINT}`;
    if (existsSync(certFile())) return `cloudflared is logged in already (${certFile()}). Delete that file to log in to another account.`;
    const child = Bun.spawn([bin, "tunnel", "login"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    this.loginChild = child;
    this.loginView = { login: "waiting" };
    this.emit(this.status());
    let log = "";
    const timer = setTimeout(() => child.kill(), LOGIN_TIMEOUT);
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      for await (const chunk of stream) {
        log = (log + dec.decode(chunk)).slice(-4000);
        const url = log.match(/https:\/\/dash\.cloudflare\.com\/\S+/)?.[0];
        if (url && this.loginChild === child && this.loginView.loginUrl !== url) {
          this.loginView = { login: "waiting", loginUrl: url };
          this.emit(this.status());
        }
      }
    };
    void read(child.stdout as ReadableStream<Uint8Array>).catch(() => {});
    void read(child.stderr as ReadableStream<Uint8Array>).catch(() => {});
    void child.exited.then((code) => {
      clearTimeout(timer);
      if (this.loginChild !== child) return;
      this.loginChild = undefined;
      this.loginView = existsSync(certFile()) ? {} : { login: "failed", loginDetail: `The login didn't finish (exit ${code}).${lastLine(log)}` };
      this.emit(this.status());
    });
  }

  /** Makes the named tunnel and its DNS record for `hostname` (or, with "", forgets the fixed address). `save` writes the
   * settings. An error says what to fix. */
  async setDomain(hostname: string, name: string, save: (hostname: string, name: string) => string | undefined): Promise<string | undefined> {
    if (this.child) return "Stop the tunnel first.";
    if (!hostname) return save("", "");
    hostname = hostname.trim().toLowerCase();
    if (!HOSTNAME_RE.test(hostname)) return "That isn't a hostname. Use one on your Cloudflare domain, like mcp.example.com.";
    if (!NAME_RE.test(name)) return "A tunnel's name is letters, digits, - and _.";
    const bin = findCloudflared();
    if (!bin) return `cloudflared isn't installed. Install it with: ${INSTALL_HINT}`;
    if (!existsSync(certFile())) return "Log in with Cloudflare first.";
    const failed = (what: string, out: string) => `${what} failed.${lastLine(out)}`;
    // An existing tunnel of this name is reused (it may be left from an earlier try), if its credentials are on this computer.
    const listed = await run(bin, ["tunnel", "list", "--output", "json", "--name", name]);
    let id: string | undefined;
    try {
      // stdout only: cloudflared's log lines are on stderr and aren't JSON. No tunnels at all prints null.
      id = ((JSON.parse(listed.stdout.trim()) ?? []) as { id: string; name: string }[]).find((t) => t.name === name)?.id;
    } catch {}
    if (!id) {
      const made = await run(bin, ["tunnel", "create", name]);
      id = made.out.match(/with id ([0-9a-f-]{36})/)?.[1];
      if (!made.ok || !id) return failed("Creating the tunnel", made.out);
    } else if (!existsSync(join(homedir(), ".cloudflared", `${id}.json`))) {
      return `A tunnel named ${name} exists in your Cloudflare account, but its credentials aren't on this computer. Pick another name.`;
    }
    const routed = await run(bin, ["tunnel", "route", "dns", name, hostname]);
    if (!routed.ok) return failed(`Pointing ${hostname} at the tunnel`, routed.out);
    // A hostname that isn't under one of the account's domains gets its record under a different name (mcp.other.com
    // becomes mcp.other.com.example.com), so check the record is the one asked for. cloudflared says "Added CNAME <name>
    // which will route to this tunnel" for a new record and "<name> is already configured to route to your tunnel" when
    // a try before already made it (the wording is in cloudflared's route dns code); save only when one of them names
    // the typed hostname.
    const named = [...routed.out.matchAll(/Added CNAME (\S+) which|(\S+) is already configured to route to your tunnel/g)].map((m) => (m[1] || m[2]).toLowerCase());
    if (!named.includes(hostname)) {
      const other = named[0];
      return other
        ? `Cloudflare made the record ${other}, not ${hostname}: ${hostname} isn't on a domain of the account you logged in with. Delete ${other} in the Cloudflare dashboard, then use a hostname under your own domain.`
        : `cloudflared didn't say it pointed ${hostname} at the tunnel, so it wasn't saved. Check the record in the Cloudflare dashboard.`;
    }
    return save(hostname, name);
  }

  /** Ends cloudflared and its listener without a state change: for the server's own exit. */
  stopChild() {
    const c = this.child;
    this.child = undefined;
    if (c) {
      try {
        (c.stdin as import("bun").FileSink).end(); // the shell ends cloudflared (TIED)
      } catch {}
      c.kill();
    }
    this.listener?.stop(true);
    this.listener = undefined;
  }

  /** For the server's own exit: the tunnel and an open login. */
  exit() {
    this.stopChild();
    const l = this.loginChild;
    this.loginChild = undefined;
    l?.kill();
  }
}

const lastLine = (log: string) => {
  const l = log.trim().split("\n").at(-1)?.trim();
  return l ? ` Last line: ${l.slice(0, 200)}` : "";
};
