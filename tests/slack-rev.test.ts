import { expect, test } from "bun:test";

// The data folder is the temp one tests/setup.ts points at before any module loads.
const { SlackBridge } = await import("../slack");
const { Team } = await import("../team");
const { createChannel, messages } = await import("../store");

// The page ignores a Slack view whose rev is lower than the one it holds, so a restarted server's first view
// must outrank every view the previous process sent, or an open page keeps showing "Slack connecting…".
test("a bridge's rev starts at the clock, so a restarted server outranks the old one", () => {
  const t0 = Date.now();
  const bridge = new SlackBridge({ emit() {}, log() {} } as any);
  expect(bridge.status().rev).toBeGreaterThanOrEqual(t0);
  bridge.changed();
  expect(bridge.status().rev).toBeGreaterThan(t0);
});

// What happens in a linked channel goes to its Slack conversation, where nobody can do anything about a process here.
test("a run that can't start is told in the app, not in the linked Slack conversation", () => {
  const sent: string[] = [];
  const bridge = Object.assign(new SlackBridge({ emit() {}, log() {} } as any) as any, {
    config: { enabled: true },
    botToken: "fake",
    postAs: (_look: unknown, to: string, content: { markdown: string }) => sent.push(`${to}: ${content.markdown}`), // nothing leaves the test
  });
  const team = new Team((e) => bridge.onEvent(e), "http://127.0.0.1:1") as any;
  const ch = createChannel("linked", "/tmp");
  bridge.links = { C1: { channelId: ch.id, conversationId: "C1" } };
  team.sayStuck(ch, "Leo's job j1", "stop the job", [4242]);
  expect(messages.get(ch.id)!.map((m) => m.text).join()).toContain("kill 4242");
  team.post(ch, { author: "system", text: "Anything else" }); // the link works
  expect(sent).toEqual(["C1: _Anything else_"]);
});

// "Heading out" says at the next start what it couldn't when the app closed, and the tokens take a moment to read.
test("what's posted while Harmonia opens reaches Slack once it's connected", async () => {
  const sent: string[] = [];
  let connected = () => {};
  const bridge = Object.assign(new SlackBridge({ emit() {}, log() {} } as any) as any, {
    config: { enabled: true },
    connect: () => new Promise<void>((done) => (connected = done)),
    postAs: (look: any, _to: string, content: { markdown: string }) => sent.push(`${look?.name}: ${content.markdown}`),
  });
  const team = new Team((e) => bridge.onEvent(e), "http://127.0.0.1:1") as any;
  const ch = createChannel("early", "/tmp");
  bridge.links = { C1: { channelId: ch.id, conversationId: "C1" } };
  bridge.start();
  team.out = { on: true, since: 5, items: [] };
  team.tell(ch, "murphy", "closed", "j1 is closed.");
  expect(sent).toEqual([]);
  bridge.botToken = "fake";
  connected();
  await Bun.sleep(1);
  expect(sent).toEqual(["Murphy: j1 is closed."]);
  team.tell(ch, "murphy", "closed", "j1 is closed.");
  team.tell(ch, "system", "all", "All closed.");
  expect(sent).toEqual(["Murphy: j1 is closed.", "undefined: _All closed._"]);
});
