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
/** How long one try gets, from cloudflared's first line until its address answers. cloudflared names the address at once,
 * but Cloudflare publishes the name in DNS a minute or more later (sometimes much more); a client that tries the address
 * before that gets Cloudflare's 502 or 530 page. The public resolver remembers "no such name" for 60 seconds, so a try
 * is long enough to see a name published at about a minute and a half. */
const TRY_MS = 150_000;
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
 * answer of "no such name" and would keep saying it after Cloudflare has published the name. */
async function published(host: string): Promise<boolean> {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) });
    return ((await r.json()) as { Status?: number }).Status === 0;
  } catch {
    return false;
  }
}

/** What a test replaces: how the name is looked up, how cloudflared is started, and the timings. */
export type TunnelOptions = {
  published?: (host: string) => Promise<boolean>;
  spawn?: (cmd: string[]) => Subprocess;
  bin?: string;
  tryMs?: number;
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
    const timer = setTimeout(() => {
      if (this.child !== child || this.view.state !== "starting") return;
      giveUp(`The tunnel's address wasn't live after ${TRIES} tries of ${(this.opts.tryMs ?? TRY_MS) / 1000} seconds; start it again.`);
    }, this.opts.tryMs ?? TRY_MS);
    // cloudflared logs to stderr; read both in case that changes.
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      for await (const chunk of stream) {
        log = (log + dec.decode(chunk)).slice(-4000);
        const url = log.match(URL_RE)?.[0];
        if (url && this.child === child && this.view.state === "starting" && !said) {
          said = true; // "on" waits for the name to answer
          void this.whenLive(child, url, timer);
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
  private async whenLive(child: Subprocess, url: string, timer: ReturnType<typeof setTimeout>) {
    const host = new URL(url).hostname;
    const check = this.opts.published ?? published;
    while (this.child === child && this.view.state === "starting") {
      if (await check(host)) {
        if (this.child !== child || this.view.state !== "starting") return;
        clearTimeout(timer);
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
