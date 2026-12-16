// The tunnel's tries (tunnel.ts): a try whose address never goes live, or whose cloudflared stops, is followed by a new
// one, up to three. The resolver and the spawn are stand-ins, so nothing here starts a real cloudflared or asks DNS.
import { expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { Tunnel, type TunnelState } from "../tunnel";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await sleep(20);
  return ok();
};

/** A cloudflared that says an address after `name` and stays up until it's killed (or `die()`d). */
function fake(name: string) {
  let end!: (code: number) => void;
  const exited = new Promise<number>((r) => (end = r));
  let killed = false;
  const line = new TextEncoder().encode(`INF |  https://${name}.trycloudflare.com  |\n`);
  const child = {
    stdin: { end() {} },
    stdout: new ReadableStream({ start: (c) => c.close() }),
    stderr: new ReadableStream({ start: (c) => (c.enqueue(line), c.close()) }),
    exited,
    kill: () => ((killed = true), end(143)),
  } as unknown as Subprocess;
  return { child, die: (code = 1) => end(code), killed: () => killed };
}

const rig = (live: (host: string) => boolean, spawn: (n: number) => Subprocess) => {
  const seen: TunnelState[] = [];
  let spawned = 0;
  const t = new Tunnel(async () => new Response("x"), (s) => seen.push(s), {
    bin: "/fake/cloudflared",
    tryMs: 300,
    pollMs: 20,
    published: async (h) => live(h),
    spawn: () => spawn(++spawned),
  });
  return { t, seen, last: () => seen.at(-1)!, spawns: () => spawned };
};

test("a try that never goes live is followed by a new one, and the state says which", async () => {
  const kids = [fake("first-try-name"), fake("second-try-name")];
  const r = rig((h) => h.startsWith("second"), (n) => kids[n - 1].child);
  expect(r.t.start()).toBeUndefined();
  expect(r.seen.at(0)).toMatchObject({ state: "starting", detail: "Try 1 of 3…" });
  expect(await until(() => r.last().state === "on")).toBe(true);
  expect(r.last().mcpUrl).toBe("https://second-try-name.trycloudflare.com/mcp");
  expect(r.seen.some((s) => s.detail === "Try 2 of 3…")).toBe(true);
  expect(kids[0].killed()).toBe(true);
  r.t.stop();
});

test("cloudflared stopping on its own goes through the same retry", async () => {
  const kids = [fake("a-one"), fake("b-two")];
  const r = rig((h) => h.startsWith("b-"), (n) => kids[n - 1].child);
  r.t.start();
  await sleep(50);
  kids[0].die(1);
  expect(await until(() => r.last().state === "on")).toBe(true);
  expect(r.spawns()).toBe(2);
  expect(r.last().url).toBe("https://b-two.trycloudflare.com");
  r.t.stop();
});

test("three tries without a live address end as failed, with nothing left running", async () => {
  const kids = [fake("x-one"), fake("x-two"), fake("x-three")];
  const r = rig(() => false, (n) => kids[n - 1].child);
  r.t.start();
  expect(await until(() => r.last().state === "failed", 8000)).toBe(true);
  expect(r.spawns()).toBe(3);
  expect(r.last().detail).toContain("3 tries");
  expect(kids.every((k) => k.killed())).toBe(true);
});

test("a spawn that throws between tries ends as failed, not 'starting' forever", async () => {
  const first = fake("only-one");
  const r = rig(() => false, (n) => {
    if (n === 1) return first.child;
    throw new Error("spawn ENOENT");
  });
  r.t.start();
  expect(await until(() => r.last().state === "failed")).toBe(true);
  expect(r.last().detail).toContain("spawn ENOENT");
  expect(first.killed()).toBe(true);
  expect(r.spawns()).toBe(2);
});

test("a first spawn that throws is an error from start()", () => {
  const r = rig(() => false, () => {
    throw new Error("nope");
  });
  expect(r.t.start()).toContain("nope");
  expect(r.seen).toEqual([]);
});
