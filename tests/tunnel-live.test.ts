// The tunnel shows "on" only once its address resolves: cloudflared names the address at once, but Cloudflare publishes
// the name a minute or more later, and a client that tries it sooner gets a 502 or 530 page. Runs in its own process,
// since a program looks for cloudflared on the PATH it started with.
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const posix = process.platform !== "win32";
const script = `
import { Tunnel } from ${JSON.stringify(join(import.meta.dir, "..", "tunnel.ts"))};
const seen = [];
let published = false;
const t = new Tunnel(async () => new Response("x"), (s) => seen.push(s), { published: async (host) => (seen.hosts = [...(seen.hosts ?? []), host], published) });
const err = t.start();
await Bun.sleep(1200);
const before = seen.at(-1)?.state;
published = true;
for (let i = 0; i < 80 && seen.at(-1)?.state !== "on"; i++) await Bun.sleep(100);
const last = seen.at(-1);
t.stop();
console.log(JSON.stringify({ err, before, last, host: seen.hosts?.[0] }));
process.exit(0);
`;

test.skipIf(!posix)("stays 'starting' until the name is published, then turns 'on'", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harmonia-tunnel-live-"));
  try {
    writeFileSync(join(dir, "cloudflared"), `#!/bin/sh\necho "INF |  https://quiet-fox-test.trycloudflare.com  |" >&2\nwhile :; do sleep 1; done\n`);
    chmodSync(join(dir, "cloudflared"), 0o755);
    const p = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    const out = JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!);
    expect(out.err).toBeUndefined();
    expect(out.before).toBe("starting");
    expect(out.host).toBe("quiet-fox-test.trycloudflare.com");
    expect(out.last).toMatchObject({ state: "on", mcpUrl: "https://quiet-fox-test.trycloudflare.com/mcp" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
