// A Cloudflare quick tunnel, started and stopped from the sidebar, so an outside Claude can reach /mcp (mcp.ts) without
// setting one up by hand. It runs the cloudflared program; nothing is added to Harmonia for it. cloudflared doesn't
// forward to Harmonia's own port: it gets a listener of its own, on a port of its own, that answers /mcp and nothing
// else, so the page, its API and its WebSocket can't be reached through the tunnel at all.
import { existsSync } from "node:fs";
import type { Server, Subprocess } from "bun";

export type TunnelState = {
  state: "off" | "starting" | "on" | "failed";
  installed: boolean;
  url?: string; // https://<name>.trycloudflare.com
  mcpUrl?: string; // the same with /mcp
  detail?: string; // why it failed or stopped
};

export const INSTALL_HINT = "brew install cloudflared";
/** How long cloudflared gets to name its address (a quick tunnel) or to connect (a named one). It does that in seconds. */
const ADDRESS_MS = 45_000;
/** How long the address then gets to answer. Cloudflare publishes a quick tunnel's name about a minute after cloudflared
 * names it, and a resolver remembers "no such name" for 60 seconds, so 150 seconds sees a name published within a minute
 * and a half. Longer isn't worth it: a name that isn't there by then has mostly never been published, and a new tunnel
 * (below) is likelier to work than waiting on this one. A client that tries the address sooner gets Cloudflare's 502 or
 * 530 page. */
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
const TIED = `exec 3<&0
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
  private listener?: Server<undefined>;
  private view: TunnelState = { state: "off", installed: false };

  /** `mcp` answers a request to /mcp; the tunnel's listener serves nothing else. */
  constructor(private mcp: (req: Request) => Promise<Response>, private emit: (t: TunnelState) => void, private opts: TunnelOptions = {}) {}

  status(): TunnelState {
    return { ...this.view, installed: !!findCloudflared() };
  }

  private set(v: Omit<TunnelState, "installed">) {
    this.view = { ...v, installed: this.view.installed };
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
    const mcp = this.mcp;
    const listener = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => (new URL(req.url).pathname === "/mcp" ? mcp(req) : new Response("Only /mcp is reachable through the tunnel.", { status: 404 })),
    });
    const cmd = [bin, "tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${listener.port}`];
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
        const url = log.match(URL_RE)?.[0];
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
}

const lastLine = (log: string) => {
  const l = log.trim().split("\n").at(-1)?.trim();
  return l ? ` Last line: ${l.slice(0, 200)}` : "";
};
