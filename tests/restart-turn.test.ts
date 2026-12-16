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

// Your answer to one teammate that also tags another goes to both (Mozart isn't asked: the stub follows the named list).
const send = (team: any, ch: any, text: string, replyTo?: string) => {
  team.turnsLeft.set(ch.id, 8);
  return team.userMessage(ch, text, replyTo);
};
const wokenFor = (team: any, ch: any, text: string, setup: (ch: any) => string | undefined) => {
  const woken: string[] = [];
  team.wake = (_c: any, id: string) => woken.push(id);
  const replyTo = setup(ch);
  send(team, ch, text, replyTo);
  return Bun.sleep(100).then(() => woken);
};

test("answering Elliot's question and tagging Sherlock wakes both", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const ch = createChannel("tag-both", tmp);
  const woken = await wokenFor(team, ch, "Yes, @Sherlock in meanwhile please review", (c) => {
    team.post(c, { author: "elliot", text: "Everything is ready but something small is broken, I can fix it, do you want me to?" });
    c.waitingOn = "elliot";
    return undefined;
  });
  expect(woken.sort()).toEqual(["elliot", "sherlock"]);
});

test("a tag with nobody waiting wakes only the tagged teammate", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const ch = createChannel("tag-only", tmp);
  const woken = await wokenFor(team, ch, "@Sherlock please review", (c) => {
    team.post(c, { author: "elliot", text: "Done, the fix is in." });
    return undefined;
  });
  expect(woken).toEqual(["sherlock"]);
});

test("the waiting teammate being the tagged one adds nobody", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const ch = createChannel("tag-waiting", tmp);
  const woken = await wokenFor(team, ch, "@Elliot yes", (c) => {
    team.post(c, { author: "elliot", text: "Shall I fix it?" });
    c.waitingOn = "elliot";
    return undefined;
  });
  expect(woken).toEqual(["elliot"]);
});

test("a reply to one teammate that tags another wakes both", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const ch = createChannel("reply-and-tag", tmp);
  const woken = await wokenFor(team, ch, "go ahead, and @Murphy test it after", (c) => team.post(c, { author: "elliot", text: "I'll fix the typo." }).id);
  expect(woken.sort()).toEqual(["elliot", "murphy"]);
});

test("an untagged teammate added by the rule is interrupted like a tagged one", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const t = team as any;
  const ch = createChannel("tag-interrupt", tmp);
  const ask = team.post(ch, { author: "elliot", text: "Fix it? @Alex" });
  route(t, ch, "start with the review stub-slow", "elliot");
  await until(() => t.busy.has("elliot"));
  const turn = t.busy.get("elliot");
  ch.waitingOn = "elliot";
  send(t, ch, "Yes, @Sherlock review meanwhile", ask.id);
  await until(() => turn.restart === true);
  await until(() => !t.busy.has("elliot") && !t.busy.has("sherlock") && !t.queue.get("elliot")?.length);
  expect(messages.get(ch.id)!.filter((m) => m.author === "sherlock" && m.kind !== "status").length).toBe(1);
  expect(t.activity.get(`${ch.id}:elliot`)).toBeUndefined();
}, 30_000);

test("an old @mention of you doesn't make that teammate wait: a tag wakes only the tagged one", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const ch = createChannel("old-mention", tmp);
  const woken = await wokenFor(team, ch, "@Sherlock please review", (c) => {
    team.post(c, { author: "elliot", text: "PR is up. @Alex" });
    team.post(c, { author: "user", text: "thanks" });
    return undefined;
  });
  expect(woken).toEqual(["sherlock"]);
});

test("a message that tags someone keeps its route, so a file right after goes to the same teammates", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const t = team as any;
  const ch = createChannel("tag-then-file", tmp);
  const ask = team.post(ch, { author: "elliot", text: "Fix it? @Alex" });
  ch.waitingOn = "elliot";
  t.wake = () => {};
  const m = send(t, ch, "Yes, @Sherlock review meanwhile");
  await until(() => !!m.meta?.routedTo);
  expect(m.meta!.routedTo!.slice().sort()).toEqual(["elliot", "sherlock"]);
  const file = team.post(ch, { author: "user", text: "", meta: { files: [{ name: "a.png" } as any] } });
  const { filesRoute } = await import("../mozart");
  expect(filesRoute(messages.get(ch.id)!, file)?.to.sort()).toEqual(["elliot", "sherlock"]);
  expect(ask.id).toBeTruthy();
});

test("an app's message doesn't answer a teammate's question to you", async () => {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const t = team as any;
  t.wake = () => {};
  const ch = createChannel("app-not-answer", tmp);
  const ask = team.post(ch, { author: "elliot", text: "Fix it? @Alex" });
  expect(ask.meta?.ask?.open).toBe(true);
  ch.waitingOn = "elliot";
  const viaApp = team.userMessage(ch, "yes, go ahead", undefined, { sender: { id: "s1", name: "Claude Duet" } });
  await until(() => !!viaApp.meta?.routedTo);
  expect(ask.meta?.ask?.open).toBe(true);
  expect(ch.waitingOn).toBe("elliot");
  // The same words from you do.
  const yours = send(t, ch, "yes, go ahead");
  await until(() => !!yours.meta?.routedTo);
  expect(ask.meta?.ask?.open).toBe(false);
  expect(ch.waitingOn).toBeUndefined();
});
