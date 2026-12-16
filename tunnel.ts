// A Cloudflare quick tunnel to this server, started and stopped from the sidebar, so an outside Claude can reach /mcp
// (mcp.ts) without setting one up by hand. It runs the cloudflared program; nothing is added to Harmonia for it. Every
// request it forwards carries Cf-Connecting-IP and X-Forwarded-For, so it reaches only /mcp (PROXIED in server.ts).
import { existsSync } from "node:fs";
import type { Subprocess } from "bun";

export type TunnelState = {
  state: "off" | "starting" | "on" | "failed";
  installed: boolean;
  url?: string; // https://<name>.trycloudflare.com
  mcpUrl?: string; // the same with /mcp
  detail?: string; // why it failed or stopped
};

export const INSTALL_HINT = "brew install cloudflared";
/** How long cloudflared gets to say its address. */
const START_TIMEOUT = 45_000;
const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

/** The cloudflared program: on the PATH, or where Homebrew puts it (an app started from the Finder has a short PATH). */
function findCloudflared(): string | undefined {
  return Bun.which("cloudflared") ?? ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"].find((p) => existsSync(p));
}

export class Tunnel {
  private child?: Subprocess;
  private view: TunnelState = { state: "off", installed: false };

  constructor(private port: number, private emit: (t: TunnelState) => void) {}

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
    const bin = findCloudflared();
    if (!bin) return `cloudflared isn't installed. Install it with: ${INSTALL_HINT}`;
    // 127.0.0.1, not localhost: the server listens on IPv4 only, and localhost can resolve to ::1 first.
    const child = Bun.spawn([bin, "tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${this.port}`], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    this.child = child;
    this.set({ state: "starting" });
    let log = "";
    const timer = setTimeout(() => {
      if (this.child !== child || this.view.state !== "starting") return;
      this.stopChild();
      this.set({ state: "failed", detail: `cloudflared gave no address in ${START_TIMEOUT / 1000} seconds.${lastLine(log)}` });
    }, START_TIMEOUT);
    // cloudflared logs to stderr; read both in case that changes.
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      for await (const chunk of stream) {
        log = (log + dec.decode(chunk)).slice(-4000);
        const url = log.match(URL_RE)?.[0];
        if (url && this.child === child && this.view.state === "starting") {
          clearTimeout(timer);
          this.set({ state: "on", url, mcpUrl: `${url}/mcp` });
        }
      }
    };
    void read(child.stderr as ReadableStream<Uint8Array>).catch(() => {});
    void read(child.stdout as ReadableStream<Uint8Array>).catch(() => {});
    void child.exited.then((code) => {
      clearTimeout(timer);
      if (this.child !== child) return; // stopped on purpose
      this.child = undefined;
      this.set({ state: "failed", detail: `cloudflared stopped (exit ${code}).${lastLine(log)}` });
    });
  }

  stop() {
    this.stopChild();
    this.set({ state: "off" });
  }

  /** Ends cloudflared without a state change: for the server's own exit. */
  stopChild() {
    const c = this.child;
    this.child = undefined;
    c?.kill();
  }
}

const lastLine = (log: string) => {
  const l = log.trim().split("\n").at(-1)?.trim();
  return l ? ` Last line: ${l.slice(0, 200)}` : "";
};
