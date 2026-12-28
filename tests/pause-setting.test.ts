// The "pause after N turns" setting (settings.json pauseAfterTurns): what counts as a value, what the pause says, Off, and
// a change between two messages. Stub runs only (no `claude`).
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Team } = await import("../team");
const { createChannel, messages } = await import("../store");
const { DATA } = await import("../paths");
const { pauseAfterTurns, saveSettings } = await import("../setup");

const tmp = mkdtempSync(join(tmpdir(), "harmonia-test-"));
const file = join(DATA, "settings.json");
const set = (v: unknown) => writeFileSync(file, JSON.stringify(v === undefined ? {} : { pauseAfterTurns: v }));
beforeEach(() => rmSync(file, { force: true }));
afterAll(() => {
  rmSync(file, { force: true }); // the data folder is shared with the other test files
  rmSync(tmp, { recursive: true, force: true });
});

const pauses = (id: string) => (messages.get(id) ?? []).filter((m) => m.meta?.paused);

/** Wakes a teammate on a handoff and lets the turn it starts go, without running it to the end. */
function turn(team: any, ch: any) {
  team.wake(ch, "elliot", team.post(ch, { author: "leo", text: "@Elliot build it" }));
  team.busy.get("elliot")?.stop();
  team.busy.delete("elliot");
}
/** How many turns start before the chat pauses, up to `max`. */
function turnsUntilPause(team: any, ch: any, max = 60) {
  const before = pauses(ch.id).length;
  for (let n = 0; n < max; n++) {
    turn(team, ch);
    if (pauses(ch.id).length > before) return n;
  }
  return Infinity;
}
function fresh(name: string) {
  const team = new Team(() => {}, "http://127.0.0.1:1") as any;
  team.coordinate = () => {}; // no Mozart: the turns here are the ones counted
  return { team, ch: createChannel(name, tmp) };
}

test("a whole number from 1 or off; anything else is 8", () => {
  for (const [v, want] of [[undefined, 8], [1, 1], [12, 12], [500, 500], ["off", Infinity], [0, 8], [-4, 8], [2.5, 8], ["16", 8], ["never", 8], [null, 8], [true, 8], [[4], 8]] as const) {
    set(v);
    expect([v, pauseAfterTurns()]).toEqual([v, want]);
  }
  writeFileSync(file, "{ not json");
  expect(pauseAfterTurns()).toBe(8);
});

test("the settings page saves a number or off, and refuses the rest", () => {
  const saved = (v: unknown) => {
    const r = saveSettings({ pauseAfterTurns: v });
    return "error" in r ? "error" : r.saved.values.pauseAfterTurns;
  };
  expect(saved("16")).toBe(16);
  expect(saved("off")).toBe("off");
  for (const bad of ["0", "1.5", "lots", 0, -1, true]) expect(saved(bad)).toBe("error");
  expect(saved("")).toBeUndefined();
  expect(pauseAfterTurns()).toBe(8);
});

test("the chat pauses after the number set, and says it", () => {
  set(4);
  const { team, ch } = fresh("pause-four");
  team.userMessage(ch, "go");
  team.busy.clear();
  expect(turnsUntilPause(team, ch)).toBe(4);
  expect(pauses(ch.id)[0].text).toBe("Paused after 4 turns. Reply to keep the team going.");
});

test("a change between two messages applies from the second one", () => {
  set(4);
  const { team, ch } = fresh("pause-change");
  team.startCount(ch);
  turn(team, ch);
  set(2); // the running count is left alone, and its pause still says 4
  expect(turnsUntilPause(team, ch)).toBe(3);
  expect(pauses(ch.id).at(-1)!.text).toStartWith("Paused after 4 turns.");
  expect(team.continueAfterPause(ch, pauses(ch.id)[0].id)).toBeUndefined(); // Continue starts over with 2
  team.busy.clear();
  expect(team.turnLimits.get(ch.id)).toBe(2);
  team.userMessage(ch, "again");
  team.busy.clear();
  expect(turnsUntilPause(team, ch)).toBe(2);
  expect(pauses(ch.id).at(-1)!.text).toStartWith("Paused after 2 turns.");
});

test("off never pauses, not even a channel with no count yet", () => {
  set("off");
  const { team, ch } = fresh("pause-off");
  expect(turnsUntilPause(team, ch)).toBe(Infinity); // nothing started a count: after a restart, say
  team.userMessage(ch, "go");
  team.busy.clear();
  expect(turnsUntilPause(team, ch)).toBe(Infinity);
  expect(team.turnsLeft.get(ch.id)).toBe(Infinity);
  set(undefined); // back to 8 with your next message
  team.userMessage(ch, "enough");
  team.busy.clear();
  expect(turnsUntilPause(team, ch)).toBe(8);
});
