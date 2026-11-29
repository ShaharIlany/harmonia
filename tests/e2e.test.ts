// End to end: the real server in stub mode (no `claude` is started), a message to Elliot, and his reply.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
let tmp = "";
let server: ReturnType<typeof Bun.spawn> | undefined;
let base = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A free port: ask the OS for one. PORT=4805 if that fails. */
function freePort(): number {
  try {
    const s = Bun.serve({ port: 0, fetch: () => new Response("") });
    const port = s.port;
    s.stop(true);
    return port ?? 4805;
  } catch {
    return Number(process.env.PORT ?? 4805);
  }
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "harmonia-e2e-"));
  mkdirSync(join(tmp, "data"));
  // The agent files go in with LF line endings: a Windows checkout may have CRLF, which agents.ts's frontmatter match
  // doesn't accept (a known bug, not fixed here), and that would crash the server on the first turn.
  const agents = join(tmp, "home", ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  const port = freePort();
  base = `http://127.0.0.1:${port}`;
  server = Bun.spawn([process.execPath, "server.ts"], {
    cwd: ROOT,
    stdout: "ignore",
    stderr: "ignore",
    env: {
      ...process.env,
      PORT: String(port),
      HARMONIA_STUB: "1",
      HARMONIA_USER: "Alex",
      HARMONIA_DATA: join(tmp, "data"),
      USERPROFILE: join(tmp, "home"),
      HOME: join(tmp, "home"),
    },
  });
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error(`server exited early with ${server.exitCode}`);
    try {
      if ((await fetch(`${base}/`)).ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("server didn't answer GET /");
}, 30_000);

afterAll(() => {
  server?.kill();
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

test("Elliot answers a message in the first channel, and the server stays up", async () => {
  const headers = { Origin: base, "content-type": "application/json" };
  const state: any = await (await fetch(`${base}/api/state`, { headers })).json();
  const channel = state.channels[0];
  expect(channel?.id).toBeTruthy();

  const res = await fetch(`${base}/api/channels/${channel.id}/messages`, { method: "POST", headers, body: JSON.stringify({ text: "Elliot, hello" }) });
  expect(res.ok).toBe(true);

  let reply: any;
  const deadline = Date.now() + 20_000;
  while (!reply && Date.now() < deadline) {
    const all = (await (await fetch(`${base}/api/channels/${channel.id}/messages`, { headers })).json()) as any[];
    reply = all.find((m) => m.author === "elliot");
    if (!reply) await sleep(300);
  }
  expect(reply).toBeTruthy();
  expect(server!.exitCode).toBeNull(); // still running
}, 30_000);

test("a GET to /api/* with another site's Host is refused, and POST and the page itself are unaffected", async () => {
  const port = new URL(base).port;
  for (const path of ["/api/state", "/api/settings", "/api/usage/summary"]) {
    expect((await fetch(`${base}${path}`, { headers: { Host: `attacker.example:${port}` } })).status).toBe(403);
    expect((await fetch(`${base}${path}`, { headers: { Host: "attacker.example" } })).status).toBe(403);
    expect((await fetch(`${base}${path}`, { headers: { Host: `localhost:${port}` } })).status).toBe(200);
    expect((await fetch(`${base}${path}`)).status).toBe(200);
  }
  expect((await fetch(`${base}/`, { headers: { Host: "attacker.example" } })).status).toBe(200); // the page holds nothing private
});

test("a stub job's transcript is served by its channel and job, and only to this server", async () => {
  const headers = { Origin: base, "content-type": "application/json" };
  const getState = async () => (await (await fetch(`${base}/api/state`, { headers })).json()) as any;
  const channel = (await getState()).channels[0];
  await fetch(`${base}/api/channels/${channel.id}/messages`, { method: "POST", headers, body: JSON.stringify({ text: "Elliot, start a job please" }) });
  let job: any;
  for (const deadline = Date.now() + 25_000; Date.now() < deadline; await sleep(300)) {
    job = (await getState()).channels[0].jobs.find((j: any) => j.status === "done");
    if (job) break;
  }
  expect(job).toBeTruthy();
  const url = (q = "", ch = channel.id, id = job.id) => `${base}/api/channels/${ch}/jobs/${id}/transcript${q}`;

  const res = await fetch(url());
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("access-control-allow-origin")).toBeNull(); // another origin can't read it
  const page: any = await res.json();
  expect(page.status).toBe("done");
  expect(page.job.id).toBe(job.id);
  expect(page.entries.map((e: any) => e.k)).toContain("tool");
  expect(page.entries.map((e: any) => e.k)).toContain("result");
  expect(Object.values(page.subs)).toEqual(["a1b2c3d4e5"]);

  // Reading on from the offset gives nothing new, and the subagent's steps are in their own page.
  const next: any = await (await fetch(url(`?after=${page.offset}`))).json();
  expect(next.entries).toEqual([]);
  const sub: any = await (await fetch(url("?sub=a1b2c3d4e5"))).json();
  expect(sub.entries.map((e: any) => e.k)).toEqual(["prompt", "tool", "result"]);
  expect((await (await fetch(url("?sub=..%2Fx"))).json() as any).missing).toBe(true);

  // Not this server's Host: refused.
  expect((await fetch(url(), { headers: { Host: "attacker.example" } })).status).toBe(403);

  // Ids that aren't a job of that channel, and numbers that aren't offsets.
  for (const id of ["..", "j1%2F..", "j1.jsonl", "J1", "j", "j99999999999999999999", "%2e%2e%2f", job.id + "%00", "j0"]) expect((await fetch(url("", channel.id, id))).status).toBe(404);
  expect((await fetch(url("", "nope"))).status).toBe(404);
  expect((await fetch(url("", "..%2Fdata"))).status).toBe(404);
  for (const q of ["?after=-1", "?after=abc", "?after=1.5", "?before=x", "?after=" + "9".repeat(30)]) expect((await fetch(url(q))).status).toBe(400);

  // A file that is there but can't be read: a page that says so, not a 500 with an HTML error.
  const root = join(tmp, "data", "stub-claude-projects");
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    const slug = readdirSync(root)[0];
    const file = join(root, slug, `${job.sessionId}.jsonl`);
    chmodSync(file, 0o000);
    try {
      const res = await fetch(url());
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ unreadable: true, missing: true, entries: [], status: "done" });
    } finally {
      chmodSync(file, 0o644);
    }
  }

  // No session file (kept somewhere else, or never written): said so, not an error.
  rmSync(root, { recursive: true, force: true });
  const gone: any = await (await fetch(url())).json();
  expect(gone).toMatchObject({ missing: true, entries: [], status: "done" });
});

test("a request with no Host header is a 400, not a crash page", async () => {
  const u = new URL(base);
  const reply = await new Promise<string>((resolve) => {
    let got = "";
    Bun.connect({ hostname: u.hostname, port: Number(u.port), socket: { open: (s) => void s.write("GET /api/state HTTP/1.0\r\n\r\n"), data: (_s, d) => void (got += d.toString()), close: () => resolve(got), error: () => resolve(got) } });
  });
  expect(reply.startsWith("HTTP/1.1 400") || reply.startsWith("HTTP/1.0 400") || reply.startsWith("HTTP/1.1 403")).toBe(true);
  expect((await fetch(`${base}/api/state`)).status).toBe(200); // and the server is still there
});
