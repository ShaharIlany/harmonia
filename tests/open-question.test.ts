// Your message that answers a teammate's question always gets that teammate a turn, never only a reaction. Stub runs
// only (no `claude`): there, a bare "thanks" is what Mozart would react to.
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
const { createChannel } = await import("../store");

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A channel where Elliot's message is already posted, and what `text` from you then gets. */
async function answer(said: string, text: string, o: { waiting?: boolean; reply?: boolean } = {}) {
  const team = new Team(() => {}, "http://127.0.0.1:1");
  const t = team as any;
  const woken: string[] = [];
  t.wake = (_: any, id: string) => woken.push(id);
  const ch = createChannel(`asked-${crypto.randomUUID().slice(0, 8)}`, tmp);
  const theirs = team.post(ch, { author: "elliot", text: said });
  if (o.waiting) ch.waitingOn = "elliot";
  const mine = team.userMessage(ch, text, o.reply ? theirs.id : undefined);
  await t.coordinating.get(ch.id);
  return { woken, reacted: mine.meta?.routeReact ?? [] };
}

const QUESTION = "@Alex want me to fix it and ship it in the same release?";

test("the teammate you're answering gets the turn", async () => {
  expect(await answer(QUESTION, "thanks", { waiting: true })).toEqual({ woken: ["elliot"], reacted: [] });
});

test("so does one whose question you reply to", async () => {
  expect(await answer(QUESTION, "thanks", { reply: true })).toEqual({ woken: ["elliot"], reacted: [] });
});

test("and one with an open question that you name", async () => {
  expect(await answer(QUESTION, "Elliot, thanks")).toEqual({ woken: ["elliot"], reacted: [] });
});

test("thanks with no question open only reacts", async () => {
  expect(await answer("Done, pushed.", "thanks", { reply: true })).toEqual({ woken: [], reacted: ["elliot"] });
});
