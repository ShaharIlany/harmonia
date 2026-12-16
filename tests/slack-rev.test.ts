import { expect, test } from "bun:test";

// The data folder is the temp one tests/setup.ts points at before any module loads.
const { SlackBridge } = await import("../slack");

// The page ignores a Slack view whose rev is lower than the one it holds, so a restarted server's first view
// must outrank every view the previous process sent, or an open page keeps showing "Slack connecting…".
test("a bridge's rev starts at the clock, so a restarted server outranks the old one", () => {
  const t0 = Date.now();
  const bridge = new SlackBridge({ emit() {}, log() {} } as any);
  expect(bridge.status().rev).toBeGreaterThanOrEqual(t0);
  bridge.changed();
  expect(bridge.status().rev).toBeGreaterThan(t0);
});
