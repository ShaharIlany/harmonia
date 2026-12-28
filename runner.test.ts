import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { defaultCompactWindow, overrideArgs, setCompactWindow, SMALL_JOB } from "./runner";

test("a small job adds sonnet at medium effort, a normal one adds nothing", () => {
  expect(overrideArgs(SMALL_JOB.model, SMALL_JOB.effort)).toEqual(["--model", "sonnet", "--effort", "medium"]);
  expect(overrideArgs()).toEqual([]);
});

describe("compaction window", () => {
  const NAMES = ["CLAUDE_CODE_AUTO_COMPACT_WINDOW", "HARMONIA_CHAT_COMPACT_WINDOW", "HARMONIA_JOB_COMPACT_WINDOW", "TEAM_CHAT_CHAT_COMPACT_WINDOW", "TEAM_CHAT_JOB_COMPACT_WINDOW"];
  const before = new Map(NAMES.map((n) => [n, process.env[n]]));
  // The tests may run inside a Harmonia job, which has these set.
  beforeEach(() => NAMES.forEach((n) => delete process.env[n]));
  afterEach(() => before.forEach((v, n) => (v === undefined ? delete process.env[n] : (process.env[n] = v))));

  const windowFor = (kind: "CHAT" | "JOB", own?: string, inherited?: string) => {
    const env: Record<string, string | undefined> = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: inherited };
    setCompactWindow(env, kind, own);
    return env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  };

  for (const [kind, fallback] of [["CHAT", "100k"], ["JOB", "200k"]] as const) {
    test(`${kind}: unset, a limit of its own, off, and both over the HARMONIA_ setting`, () => {
      expect(windowFor(kind)).toBe(fallback);
      expect(windowFor(kind, "")).toBe(fallback);
      expect(windowFor(kind, "300k")).toBe("300k");
      expect(windowFor(kind, "off")).toBe("1000000");
      expect(defaultCompactWindow(kind)).toBe(fallback);

      process.env[`HARMONIA_${kind}_COMPACT_WINDOW`] = "150k";
      expect(windowFor(kind)).toBe("150k");
      expect(windowFor(kind, "300k")).toBe("300k");
      expect(windowFor(kind, "off")).toBe("1000000");
      expect(defaultCompactWindow(kind)).toBe("150k");

      process.env[`HARMONIA_${kind}_COMPACT_WINDOW`] = "off";
      expect(windowFor(kind)).toBeUndefined();
      expect(windowFor(kind, "300k")).toBe("300k");
      expect(defaultCompactWindow(kind)).toBe("off");
    });

    test(`${kind}: an inherited value stays for the default and loses to the teammate's choice`, () => {
      expect(windowFor(kind, "", "500k")).toBe("500k");
      expect(windowFor(kind, "300k", "500k")).toBe("300k");
      expect(windowFor(kind, "off", "500k")).toBe("1000000");
      process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = "500k";
      expect(defaultCompactWindow(kind)).toBe("500k");
    });
  }
});
