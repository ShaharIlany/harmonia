// The door of the phones' listener (phones.ts): it takes each connection from the network, keeps count, and passes what
// comes through to the HTTP server behind it, which listens on this computer only.
//
// It's here because every connection costs the process a file descriptor, whoever makes it and whether it ever says
// anything, and the page on the Mac needs descriptors too: a Mac app may start with as few as 256. Bun's HTTP server
// says nothing about a connection until a whole request has come in, so without the door any computer on the Wi-Fi could
// hold a thousand open and leave the user's own Harmonia unable to answer.
//
// A connection is a stranger until the HTTP server vouches for it (a paired phone's token came with a request). A
// stranger gets little of everything: few connections, a few seconds, and a few KB. A new one takes the oldest
// stranger's place, because a phone proves itself within moments while whoever holds connections open never does.
import { connect, createServer, type Server, type Socket } from "node:net";

export type DoorLimits = {
  /** Strangers at once, from one address and in all. */
  perAddress: number;
  strangers: number;
  /** Connections of one phone, and of all of them. */
  perPhone: number;
  phones: number;
  /** How long a stranger may stay, and how much it may send. Enough for hello and pairing, which are a few lines. */
  strangerMs: number;
  strangerBytes: number;
};
// Behind the door each connection that has sent something takes three descriptors: its own, and both ends of the one to
// the HTTP server. So these add up to 168 at most, whatever comes in, and the server itself needs a few dozen. A phone
// that opens the app makes about ten at once.
export const LIMITS: DoorLimits = { perAddress: 16, strangers: 24, perPhone: 16, phones: 32, strangerMs: 10_000, strangerBytes: 32 * 1024 };

type Visit = { socket: Socket; address: string; inner?: Socket; port?: number; phone?: string; bytes: number; held: boolean; timer: Timer };

export class Door {
  private server?: Server;
  private visits = new Set<Visit>(); // in the order they came
  private byPort = new Map<number, Visit>(); // the inner connection's port, which is how the HTTP server sees it

  constructor(
    /** The port of the HTTP server behind the door, on 127.0.0.1. */
    private inner: number,
    /** Whether an address may knock at all. */
    private near: (address: string) => boolean,
    private limits: DoorLimits = LIMITS,
  ) {}

  /** Opens the door. Rejects when the port is taken. */
  open(port: number, hostname: string): Promise<number> {
    return new Promise((done, fail) => {
      const server = createServer((s) => this.visit(s));
      server.once("error", fail);
      server.listen(port, hostname, () => {
        server.off("error", fail);
        server.on("error", (e) => console.error(`[phones] ${e.message}`));
        this.server = server;
        done((server.address() as { port: number }).port);
      });
    });
  }

  private strangers = () => [...this.visits].filter((v) => !v.phone);

  private visit(socket: Socket) {
    const address = socket.remoteAddress ?? "";
    if (!this.near(address)) return void socket.destroy();
    const strangers = this.strangers();
    const same = strangers.filter((v) => v.address === address);
    if (same.length >= this.limits.perAddress) this.end(same[0]);
    else if (strangers.length >= this.limits.strangers) this.end(strangers[0]);
    const v: Visit = { socket, address, bytes: 0, held: false, timer: setTimeout(() => this.end(v), this.limits.strangerMs) };
    this.visits.add(v);
    socket.on("data", (chunk) => {
      v.bytes += chunk.length;
      const inner = (v.inner ??= this.connect(v));
      // Past what a stranger may send, the rest waits outside until the first of it has proven to be a phone's.
      v.held = !v.phone && v.bytes >= this.limits.strangerBytes;
      if (!inner.write(chunk) || v.held) socket.pause();
    });
    socket.on("drain", () => v.inner?.resume());
    socket.on("end", () => v.inner?.end());
    socket.on("error", () => this.end(v));
    socket.on("close", () => this.end(v));
  }

  private connect(v: Visit): Socket {
    const inner = connect(this.inner, "127.0.0.1");
    // Nothing is sent before this, so the HTTP server never sees a connection that isn't in the list.
    inner.on("connect", () => {
      if (!this.visits.has(v)) return void inner.destroy();
      v.port = inner.localPort;
      this.byPort.set(v.port!, v);
    });
    inner.on("data", (chunk) => {
      if (!v.socket.write(chunk)) inner.pause();
    });
    inner.on("drain", () => !v.held && v.socket.resume());
    inner.on("end", () => v.socket.end());
    inner.on("error", () => this.end(v));
    inner.on("close", () => {
      // The HTTP server is done with it. The other side gets a while to take the last of the answer and close, too.
      v.socket.end();
      clearTimeout(v.timer);
      v.timer = setTimeout(() => this.end(v), this.limits.strangerMs);
    });
    return inner;
  }

  private end(v: Visit) {
    if (!this.visits.delete(v)) return;
    clearTimeout(v.timer);
    if (v.port !== undefined && this.byPort.get(v.port) === v) this.byPort.delete(v.port);
    v.socket.destroy();
    v.inner?.destroy();
  }

  /** Where a request comes from, by the port the HTTP server sees. Undefined when it didn't come through the door. */
  address = (port: number | undefined): string | undefined => (port === undefined ? undefined : this.byPort.get(port)?.address);

  /** A paired phone's token came in on this connection, so it's no stranger any more. False when that phone, or all of
   * them together, have as many as they may. */
  vouch(port: number, phone: string): boolean {
    const v = this.byPort.get(port);
    if (!v) return false;
    if (v.phone === phone) return true;
    const known = [...this.visits].filter((x) => x.phone && x !== v);
    if (known.length >= this.limits.phones || known.filter((x) => x.phone === phone).length >= this.limits.perPhone) return false;
    v.phone = phone;
    clearTimeout(v.timer);
    if (v.held) {
      v.held = false;
      v.socket.resume();
    }
    return true;
  }

  /** Whether this connection is a phone's. */
  knows = (port: number): boolean => !!this.byPort.get(port)?.phone;

  /** Cuts every connection of a phone, with whatever is still coming in on them. */
  dismiss(phone: string) {
    for (const v of [...this.visits]) if (v.phone === phone) this.end(v);
  }

  count = () => ({ strangers: this.strangers().length, phones: this.visits.size - this.strangers().length });

  close() {
    this.server?.close();
    this.server = undefined;
    for (const v of [...this.visits]) this.end(v);
  }
}
