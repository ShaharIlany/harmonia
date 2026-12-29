// "Heading out" on the real server in stub mode: its routes, the job starts it refuses, and the app killed while jobs
// are still saving, then opened again.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const tmp = mkdtempSync(join(tmpdir(), "harmonia-out-app-"));
const data = join(tmp, "data");
const home = join(tmp, "home");
let server: ReturnType<typeof Bun.spawn> | undefined;
let base = "";

function freePort(): number {
  const s = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = s.port!;
  s.stop(true);
  return port;
}
async function until<T>(ok: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const v = await ok();
    if (v) return v as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(100);
  }
}
async function open() {
  const port = freePort();
  base = `http://127.0.0.1:${port}`;
  server = Bun.spawn([process.execPath, "server.ts"], {
    cwd: ROOT,
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, PORT: String(port), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", HARMONIA_DATA: data, HARMONIA_CWD: tmp, USERPROFILE: home, HOME: home },
  });
  await until(() => fetch(`${base}/`).then((r) => r.ok, () => false), "the server");
}
const state = async (): Promise<any> => (await fetch(`${base}/api/state`, { headers: { Origin: base } })).json();
async function post(path: string, body: object = {}) {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { Origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
}
const file = () => JSON.parse(readFileSync(join(data, "heading-out.json"), "utf8"));

beforeAll(async () => {
  const agents = join(home, ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  mkdirSync(data);
  for (const f of readdirSync(join(ROOT, "agents"))) writeFileSync(join(agents, f), readFileSync(join(ROOT, "agents", f), "utf8").split("\r\n").join("\n"));
  await open();
}, 30_000);
afterAll(async () => {
  server?.kill();
  await server?.exited;
  rmSync(tmp, { recursive: true, force: true });
});

test("killed halfway, opened again: still on, nothing running, and it all goes on once you say so", async () => {
  const ch = (await state()).channels[0].id;
  const jobs = async () => (await state()).channels.find((c: any) => c.id === ch).jobs;
  await post(`/api/channels/${ch}/messages`, { text: "@Elliot start a job please\nstub-slow stub-deaf" });
  await until(async () => (await jobs()).some((j: any) => j.status === "running"), "the job");
  await until(async () => (await state()).sessions.every((s: any) => !s.busyIn), "the reply");
  // Elliot's reply may be listed beside the job: nobody has followed up on it yet.
  const jobItems = (h: any) => h.items.filter((i: any) => i.kind === "job");
  const on = (await post("/api/heading-out")).body;
  expect(on.on).toBe(true);
  expect(jobItems(on)).toMatchObject([{ state: "saving", agentId: "elliot" }]);
  expect((await post("/api/heading-out")).body).toEqual(on);

  server!.kill(9); // the Mac goes down before the job has answered
  await server!.exited;
  const h = file();
  expect(jobItems(h)[0].state).toBe("saving");
  writeFileSync(join(data, "heading-out.json"), JSON.stringify({ ...h, since: h.since - 3 * 86_400_000 })); // days ago

  await open();
  const back = await state();
  expect(back.headingOut).toMatchObject({ on: true, sendTo: "emily" });
  expect(jobItems(back.headingOut)).toMatchObject([{ state: "cut", agentId: "elliot" }]);
  await Bun.sleep(1500);
  expect((await jobs()).map((j: any) => j.status)).toEqual(["stopped"]);

  // It still answers, and starts nothing.
  await post(`/api/channels/${ch}/messages`, { text: "@Elliot start a job please" });
  const history = async () => (await (await fetch(`${base}/api/channels/${ch}/messages`, { headers: { Origin: base } })).json()) as any;
  await until(async () => JSON.stringify(await history()).includes("start nothing now"), "the short answer");
  expect(await jobs()).toHaveLength(1);

  expect((await post("/api/heading-out/resume")).body).toEqual({ skipped: [] });
  expect((await jobs()).map((j: any) => j.status)).toEqual(["running"]);
  expect((await post("/api/heading-out/resume")).body).toEqual({ skipped: [] }); // the second window's press
  expect((await jobs()).length).toBe(1);
  expect(file()).toMatchObject({ on: false, items: [] });

  // Off again, and this time the list goes to Murphy.
  await post("/api/heading-out");
  expect((await post("/api/heading-out/send", { agentId: "nobody" })).status).toBe(404);
  const sent = await post("/api/heading-out/send", { agentId: "murphy" });
  expect((await state()).channels.find((c: any) => c.id === sent.body.channelId).dm).toBe("murphy");
  expect((await post("/api/heading-out/send", { agentId: "murphy" })).status).toBe(409);
  expect((await state()).headingOut).toMatchObject({ on: false, sendTo: "murphy", items: [] });
  await until(async () => (await jobs())[0].status === "stopped", "the job to stop");
  expect(existsSync(join(data, "resume.json"))).toBe(false);
}, 60_000);
