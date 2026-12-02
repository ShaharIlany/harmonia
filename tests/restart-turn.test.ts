// Your new message for a teammate that's still answering you: its running turn is dropped (nothing of it is posted)
// and a new turn reads both messages. A message for someone else leaves it alone. Stub runs only (no `claude`).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const tmp = mkdtempSync(join(tmpdir(), "harmonia-test-"));
mkdirSync(join(tmp, ".claude", "agents"), { recursive: true });
for (const f of readdirSync(join(root, "agents")))
  if (f.endsWith(".md")) writeFileSync(join(tmp, ".claude", "agents", f), readFileSync(join(root, "agents", f), "utf8").split(String.fromCharCode(13)).join(""));
Object.assign(process.env, { HARMONIA_DATA: join(tmp, "data"), HARMONIA_STUB: "1", HARMONIA_USER: "Alex", USERPROFILE: tmp, HOME: tmp });

const { Team } = await import("../team");
const { createChannel, messages } = await import("../store");

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const until = async (ok: () => boolean) => {
  const deadline = Date.now() + 15_000;
  while (!ok() && Date.now() < deadline) await Bun.sleep(50);
  expect(ok()).toBe(true);
};
const route = (team: any, ch: any, text: string, to: string) => {
  const m = team.post(ch, { author: "user", text });
  team.turnsLeft.set(ch.id, 8);
  team.coordinate(ch, m, undefined, [to]);
  return m;
};

test("same teammate: the running turn is dropped and the new one reads both messages", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const t = team as any;
  const ch = createChannel("restart-same", tmp);
  // What the teammate has read when each of its turns starts: the second one must begin before the first message.
  const startedAt: (number | undefined)[] = [];
  const start = t.start.bind(t);
  t.start = (c: any, id: string) => (id === "elliot" && startedAt.push(c.lastSeen.elliot), start(c, id));
  const notes: string[] = [];
  const queueEvent = t.queueEvent.bind(t);
  t.queueEvent = (c: any, id: string, text: string) => (notes.push(text), queueEvent(c, id, text));
  const first = route(t, ch, "first question, start a job stub-slow", "elliot");
  await until(() => t.busy.has("elliot"));
  const firstTurn = t.busy.get("elliot");
  const second = route(t, ch, "second question", "elliot");
  await until(() => t.busy.get("elliot") && t.busy.get("elliot") !== firstTurn);
  expect(firstTurn.restart).toBe(true);
  await until(() => !t.busy.has("elliot") && !t.queue.get("elliot")?.length);

  const replies = messages.get(ch.id)!.filter((m) => m.author === "elliot" && m.kind !== "status" && m.kind !== "job");
  // One reply only, to the second message, and it read the first one too.
  expect(replies.length).toBe(1);
  expect(replies[0].meta?.answers).toBe(second.id);
  expect(notes.length).toBe(1); // the new turn was told about the job the dropped one started
  expect(notes[0]).toContain("j1");
  expect(ch.jobs.length).toBe(1); // the new turn doesn't start it again
  expect(startedAt.length).toBe(2);
  expect(startedAt[1] ?? 0).toBeLessThanOrEqual(messages.get(ch.id)!.indexOf(first));
  expect(messages.get(ch.id)!.some((m) => m.author === "elliot" && /stopped/.test(m.text))).toBe(false);
  // Nothing is left queued and no typing bar stays on.
  expect(t.events.get(`${ch.id}:elliot`)).toBeUndefined();
  expect(t.activity.get(`${ch.id}:elliot`)).toBeUndefined();
}, 30_000);

test("another teammate: the first turn keeps running and posts its reply", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const t = team as any;
  const ch = createChannel("restart-other", tmp);
  route(t, ch, "first question", "elliot");
  await until(() => t.busy.has("elliot"));
  const firstTurn = t.busy.get("elliot");
  route(t, ch, "second question", "murphy");
  await until(() => t.busy.has("murphy"));
  expect(firstTurn.restart).toBeUndefined();
  expect(t.busy.get("elliot")).toBe(firstTurn);
  await until(() => ["elliot", "murphy"].every((id) => messages.get(ch.id)!.some((m) => m.author === id && m.kind !== "status")));
  const elliot = messages.get(ch.id)!.filter((m) => m.author === "elliot" && m.kind !== "status");
  expect(elliot.length).toBe(1);
  expect(elliot[0].text).toContain("first question");
}, 30_000);
