// The rule for a new channel's name, and a channel from before the rule, whose id is percent-encoded in the page's paths.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHANNEL_NAME, CHANNEL_NAME_ERROR } from "../store";

// A real server in stub mode, started on data with a Hebrew-named channel already in it.
const OLD = "תיקון-תזכורות-abc123";
let tmp = "";
let base = "";
let server: ReturnType<typeof Bun.spawn> | undefined;
const post = (path: string, body: object) => fetch(`${base}${path}`, { method: "POST", headers: { Origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "harmonia-names-"));
  mkdirSync(join(tmp, "data"));
  const old = { id: OLD, name: "תיקון-תזכורות", cwd: tmp, createdAt: 1, lastSeen: {}, allowedTools: [], jobs: [], nextJob: 1 };
  writeFileSync(join(tmp, "data", "channels.json"), JSON.stringify([old]));
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = probe.port;
  probe.stop(true);
  base = `http://127.0.0.1:${port}`;
  server = Bun.spawn([process.execPath, "server.ts"], {
    cwd: join(import.meta.dir, ".."),
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, PORT: String(port), HARMONIA_DATA: join(tmp, "data") },
  });
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${base}/`)).ok) return;
    } catch {}
    await Bun.sleep(250);
  }
  throw new Error("server didn't answer GET /");
}, 30_000);

afterAll(async () => {
  server?.kill();
  await server?.exited;
  rmSync(tmp, { recursive: true, force: true });
});

test("a name is English letters, digits, spaces and punctuation", () => {
  for (const ok of ["general", "Fix the Bug", "abc-124", "v1.2 / api_v2 #3!", "7", "Tom's (old) stuff"]) expect([ok, CHANNEL_NAME.test(ok)]).toEqual([ok, true]);
  for (const no of ["תיקון תזכורות", "bug תיקון", "café", "party 🎉", "naïve", "проект", "---", "!!!", ""]) expect([no, CHANNEL_NAME.test(no)]).toEqual([no, false]);
});

test("a name that isn't English is refused before anything is made", async () => {
  for (const name of ["תיקון", "bug תיקון", "party 🎉"]) {
    const res = await post("/api/channels", { name, cwd: tmp });
    expect([res.status, await res.json()]).toEqual([400, { error: CHANNEL_NAME_ERROR }]);
  }
  expect((await (await post("/api/channels", { name: "Fix the Bug", cwd: tmp })).json() as any).name).toBe("fix-the-bug");
  const state = (await (await fetch(`${base}/api/state`)).json()) as any;
  expect(state.channels.map((c: any) => c.name)).toEqual(["תיקון-תזכורות", "fix-the-bug"]);
});

test("an older Hebrew channel opens, takes messages and can be archived", async () => {
  const at = `/api/channels/${encodeURIComponent(OLD)}`;
  expect((await post(`${at}/messages`, { text: "hello" })).status).toBe(200);
  const messages = (await (await fetch(`${base}${at}/messages`)).json()) as any[];
  expect(messages.map((m) => m.text)).toContain("hello");
  expect((await fetch(`${base}/api/channels/%E0%A4/messages`)).status).toBe(404);
  // Archiving is refused while a teammate is still answering.
  let status = 0;
  for (let i = 0; i < 60 && status !== 200; i++) {
    status = (await post(`${at}/status`, { status: "archived" })).status;
    if (status !== 200) await Bun.sleep(250);
  }
  expect(status).toBe(200);
}, 30_000);
