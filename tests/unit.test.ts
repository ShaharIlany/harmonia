// Unit tests for the pure functions. tests/setup.ts (the bunfig preload) points the data folder and home at temp
// folders before these modules load.
import { afterAll, describe, expect, test } from "bun:test";
import { decide, fallback, onlyFiles, parseDecision, settle } from "../mozart";
import { markedPick, mightAskSeveral, parseSplit } from "../ask-split";
import { addressedAtStart, handoffs, mentions } from "../roster";
import { bubbles, etaWarning, parseTask, readEta } from "../team";
import { resolveTools, suggestTools } from "../tool-catalog";
import { STATUS_MARKS, topicOf } from "../slack-marks";
import type { Message } from "../store";

const msg = (author: string, text: string): Message => ({ id: `${author}-${text}`, ts: 0, author, text });

describe("parseDecision", () => {
  test("reads who answers, a reaction and the reason", () => {
    const d = parseDecision('Sure: {"answer": ["elliot", "Sherlock"], "react": {"leo": "👍"}, "why": "code\\nreview"}');
    expect(d).toEqual({ to: ["elliot", "sherlock"], react: [{ by: "leo", emoji: "👍" }], why: "code review" });
  });
  test("accepts a single id as a string and @names", () => {
    expect(parseDecision('{"answer": "@Emily"}')?.to).toEqual(["emily"]);
  });
  test("rejects a made-up id, even next to a real one", () => {
    expect(parseDecision('{"answer": ["elliot", "bob"]}')).toBeUndefined();
  });
  test("rejects text that isn't a decision", () => {
    expect(parseDecision("no json here")).toBeUndefined();
    expect(parseDecision("{not json}")).toBeUndefined();
    expect(parseDecision('{"why": "no answer key"}')).toBeUndefined();
  });
  test("an empty answer means nobody", () => {
    expect(parseDecision('{"answer": []}')?.to).toEqual([]);
  });
  test("leaves out reactions with an unknown teammate or something that isn't one emoji", () => {
    const d = parseDecision('{"answer": [], "react": {"nobody": "👍", "leo": "thanks", "elliot": "🙏", "murphy": "👍👍"}}');
    expect(d?.react).toEqual([{ by: "elliot", emoji: "🙏" }]);
  });
  test("clips a long reason", () => {
    expect(parseDecision(`{"answer": [], "why": "${"x".repeat(200)}"}`)!.why.length).toBeLessThanOrEqual(81);
  });
});

describe("parseSplit", () => {
  test("reads the questions, keeps an empty pick, drops repeats and a second answer next to a pick", () => {
    const raw = `Here: [{"question":"CSS or React?","recommended":"CSS","alternative":"React","other":"Both"},
      {"question":"Graphite or grey?","recommended":"","alternative":"Graphite","other":"graphite"}]`;
    expect(parseSplit(raw)).toEqual([
      { question: "CSS or React?", recommended: "CSS", alternative: "React" },
      { question: "Graphite or grey?", recommended: "", alternative: "Graphite" },
    ]);
  });
  test("one question is no split; nonsense is undefined", () => {
    expect(parseSplit(`[{"question":"Push it?","recommended":"","alternative":"Yes"}]`)).toEqual([]);
    expect(parseSplit("no idea")).toBeUndefined();
    expect(parseSplit(`[{"recommended":"x"},{"question":"y"}]`)).toBeUndefined();
  });
  test("more than 8 questions is no split", () => {
    const nine = JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ question: `Q${i}?`, recommended: "", alternative: "Yes" })));
    expect(parseSplit(nine)).toEqual([]);
  });
  test("a pick the teammate didn't mark becomes a plain answer", () => {
    const leo = "@Shahar four calls:\n1. CSS restyle (my pick) or the full React/shadcn rewrite?\n2. Graphite like the mockup, or a quieter grey?";
    const raw = `[{"question":"CSS or React?","recommended":"CSS restyle","alternative":"Full React/shadcn rewrite"},
      {"question":"Graphite or grey?","recommended":"Quieter grey","alternative":"Graphite like the mockup"}]`;
    expect(parseSplit(raw, leo)).toEqual([
      { question: "CSS or React?", recommended: "CSS restyle", alternative: "Full React/shadcn rewrite" },
      { question: "Graphite or grey?", recommended: "", alternative: "Quieter grey", other: "Graphite like the mockup" },
    ]);
  });
  test("markedPick: the pick's words near a pick mark, in the message or the lines before", () => {
    expect(markedPick("Neutral grey", "[23:30] Leo: My pick is shadcn's neutral grey look.\n@Shahar which one?")).toBe(true);
    expect(markedPick("Option B", "I'd go with option B, it's simpler.")).toBe(true);
    expect(markedPick("Option B", "Option A or option B? Up to you.")).toBe(false);
    expect(markedPick("", "my pick")).toBe(false);
    expect(markedPick("Full React/shadcn rewrite", "1. CSS restyle (my pick) or the full React/shadcn rewrite?")).toBe(false);
  });
  test.each([
    ["Option A", "My pick is option B, a simpler path"],
    ["B", "I'd pick A, but B is fine too"],
    ["No", "My pick is to wait, no rush"],
    ["Apple setup", "Should we follow the recommended Apple setup or our own?"],
  ])("markedPick refuses %p in %p", (answer, source) => {
    expect(markedPick(answer, source)).toBe(false);
  });
  test.each([
    ["Apple setup", "Should we follow the Apple setup (recommended) or our own?"],
    ["Apple setup", "1. Setup?\nRecommended: Apple setup\n2. Other?"],
    ["A", "A (recommended) or B?"],
    ["Option A", "My pick is option A, a simpler path"],
    ["CSS", "1. CSS (recommended) or React?"],
    ["Option B", "I'd recommend option B, it's simpler."],
    ["A", "My pick: A. B is faster though."],
    ["כן", "ההמלצה שלי: כן"],
    ["עיצוב חדש", "ההמלצה שלי היא העיצוב החדש"],
    ["עיצוב חדש", "אני הולכת על העיצוב החדש"],
  ])("markedPick counts %p in %p", (answer, source) => {
    expect(markedPick(answer, source)).toBe(true);
  });
  test("only a message with two question marks is worth a call", () => {
    expect(mightAskSeveral("Push it?")).toBe(false);
    expect(mightAskSeveral("1. A or B?\n2. C or D?")).toBe(true);
  });
});

describe("fallback", () => {
  test("a teammate's message wakes nobody", () => {
    const m = msg("elliot", "done");
    expect(fallback([m], m).to).toEqual([]);
  });
  test("nobody in the conversation goes to the triage teammate", () => {
    const m = msg("user", "hello");
    expect(fallback([m], m).to).toEqual(["emily"]);
  });
  test("continues with the teammate in the conversation", () => {
    const all = [msg("user", "Elliot, hi"), msg("elliot", "hi"), msg("user", "and now?")];
    expect(fallback(all, all[2]).to).toEqual(["elliot"]);
  });
  test("a teammate that asked the user a question gets the answer", () => {
    const all = [msg("sherlock", "@Alex which one?"), msg("elliot", "working"), msg("user", "the first")];
    expect(fallback(all, all[2]).to).toEqual(["sherlock"]);
  });
  test("a teammate the channel is waiting on gets the answer", () => {
    const all = [msg("elliot", "working"), msg("user", "yes")];
    expect(fallback(all, all[1], "leo").to).toEqual(["leo"]);
  });
});

describe("a message that is only a file", () => {
  const file = { name: "Pasted image.png" } as any;
  const shot = (text = ""): Message => ({ ...msg("user", text), meta: { files: [file] } });
  test("is recognised, and a caption or no file is not", () => {
    expect(onlyFiles(shot())).toBe(true);
    expect(onlyFiles(shot("see this"))).toBe(false);
    expect(onlyFiles(msg("user", ""))).toBe(false);
  });
  test("after Elliot's post routes to Elliot", () => {
    const all = [msg("user", "run it"), msg("elliot", "done, 3 findings"), shot()];
    expect(fallback(all, all[2]).to).toEqual(["elliot"]);
  });
});

describe("decide for a message that is only a file", () => {
  const file = { name: "Pasted image.png" } as any;
  const shot = (): Message => ({ ...msg("user", ""), id: "shot", meta: { files: [file] } });
  const stubBefore = process.env.HARMONIA_STUB;
  afterAll(() => {
    if (stubBefore === undefined) delete process.env.HARMONIA_STUB;
    else process.env.HARMONIA_STUB = stubBefore;
  });
  const route = async (all: Message[]) => {
    process.env.HARMONIA_STUB = "1"; // the rules decide, no Haiku run
    const ch = { id: "c", name: "c" } as any;
    return (await decide({ ch, all, msg: all[all.length - 1], line: (m) => m.text })).to;
  };
  test("after Elliot's post goes to Elliot", async () => {
    expect(await route([msg("user", "run it"), msg("elliot", "done"), shot()])).toEqual(["elliot"]);
  });
  test("after '@Leo text' goes to Leo, not the last speaker", async () => {
    expect(await route([msg("elliot", "done"), msg("user", "@Leo look at this"), shot()])).toEqual(["leo"]);
  });
  test("after a message with a stored route goes where it went", async () => {
    const prev = { ...msg("user", "what now?"), meta: { routedTo: ["sherlock"] } };
    expect(await route([msg("elliot", "done"), prev, shot()])).toEqual(["sherlock"]);
  });
});

describe("a teammate with a job running never only reacts", () => {
  const like = (...ids: string[]) => ({ to: [], react: ids.map((by) => ({ by, emoji: "👍" })) });
  test("the one Mozart picked for the reaction gets the turn", () => {
    expect(settle(like("murphy"), { author: "user", working: ["murphy"] })).toEqual({ to: ["murphy"], react: [] });
  });
  test("the one your message names gets the turn", () => {
    expect(settle(like("murphy"), { author: "user", addressed: ["murphy"], working: ["murphy"] })).toEqual({ to: ["murphy"], react: [] });
  });
  test("without a job it reacts", () => {
    expect(settle(like("murphy"), { author: "user", addressed: ["murphy"], working: [] })).toEqual({ to: [], react: like("murphy").react });
  });
  test("someone else's job wakes nobody", () => {
    expect(settle(like("elliot"), { author: "user", working: ["murphy"] })).toEqual({ to: [], react: like("elliot").react });
  });
  test("a teammate's message wakes nobody for it", () => {
    expect(settle(like("murphy"), { author: "elliot", working: ["murphy"] })).toEqual({ to: [], react: [] });
  });
  test("decide reads the channel's running jobs", async () => {
    const before = process.env.HARMONIA_STUB;
    process.env.HARMONIA_STUB = "1";
    const all = [msg("user", "Murphy, thanks")];
    const route = async (status: string) => {
      const ch = { id: "c", name: "c", jobs: [{ agentId: "murphy", status }] } as any;
      const d = await decide({ ch, all, msg: all[0], line: (m) => m.text, addressed: ["murphy"] });
      return { to: d.to, react: d.react.map((r) => r.by) };
    };
    try {
      expect(await route("running")).toEqual({ to: ["murphy"], react: [] });
      expect(await route("done")).toEqual({ to: [], react: ["murphy"] });
    } finally {
      if (before === undefined) delete process.env.HARMONIA_STUB;
      else process.env.HARMONIA_STUB = before;
    }
  });
});

describe("a teammate you're answering never only reacts", () => {
  const like = { to: [], react: [{ by: "elliot", emoji: "👍" }] };
  test("a 👍 to \"fix it on the same pr\" still gives Elliot the turn", () => {
    expect(settle(like, { author: "user", asked: ["elliot"], working: [] })).toEqual({ to: ["elliot"], react: [] });
  });
  test("even when Mozart picked nobody", () => {
    expect(settle({ to: [], react: [] }, { author: "user", asked: ["elliot"], working: [] })).toEqual({ to: ["elliot"], react: [] });
  });
});

describe("mentions", () => {
  test("finds teammates and the user, once each, ignoring case", () => {
    expect(mentions("@elliot and @Sherlock, ask @Alex; @ELLIOT again").sort()).toEqual(["elliot", "sherlock", "user"]);
  });
  test("ignores names that aren't teammates", () => {
    expect(mentions("@nobody hi")).toEqual([]);
  });
});

describe("handoffs", () => {
  test("a request to a teammate is a handoff", () => {
    expect(handoffs("@Sherlock please review it")).toEqual(["sherlock"]);
  });
  test("a question to the user that names a teammate is not", () => {
    expect(handoffs("@Alex, OK to hand it to @Elliot?")).toEqual([]);
  });
  test("is decided per sentence", () => {
    expect(handoffs("@Alex, OK to hand it to @Elliot? Meanwhile @Sherlock please review it.")).toEqual(["sherlock"]);
    expect(handoffs("Done.\n@Leo take a look")).toEqual(["leo"]);
  });
});

describe("addressedAtStart", () => {
  test("a name then a comma or colon", () => {
    expect(addressedAtStart("Sherlock, can you look?")).toBe("sherlock");
    expect(addressedAtStart("  leo: plan this")).toBe("leo");
  });
  test("not a name without the comma, or not a teammate", () => {
    expect(addressedAtStart("Sherlock can you look?")).toBeUndefined();
    expect(addressedAtStart("Hello, Sherlock")).toBeUndefined();
  });
});

describe("bubbles", () => {
  test("splits at lines with only ---", () => {
    expect(bubbles("one\n---\ntwo\n  ---  \nthree")).toEqual(["one", "two", "three"]);
  });
  test("never splits inside a code block", () => {
    const text = "before\n```\na\n---\nb\n```\n---\nafter";
    expect(bubbles(text)).toEqual(["before\n```\na\n---\nb\n```", "after"]);
  });
  test("drops empty bubbles", () => {
    expect(bubbles("---\n\n---\nhi\n---")).toEqual(["hi"]);
  });
  test("no divider is one bubble", () => {
    expect(bubbles("a --- b")).toEqual(["a --- b"]);
  });
});

describe("parseTask", () => {
  test("a custom id, in any case", () => {
    expect(parseTask("abc-123")).toEqual({ id: "ABC-123", url: "https://app.clickup.com/t/999/ABC-123" });
  });
  test("a bare number gets the task prefix", () => {
    expect(parseTask("42")?.id).toBe("ABC-42");
  });
  test("an internal id", () => {
    expect(parseTask("1amkz0hxp0q")).toEqual({ id: "1amkz0hxp0q", url: "https://app.clickup.com/t/1amkz0hxp0q" });
  });
  test("a ClickUp link keeps its url", () => {
    const url = "https://app.clickup.com/t/999/abc-7";
    expect(parseTask(url)).toEqual({ id: "ABC-7", url });
  });
  test("anything else is not a task", () => {
    expect(parseTask("hello there")).toBeUndefined();
    expect(parseTask("https://example.com/t/ABC-1")).toBeUndefined();
  });
});

describe("readEta", () => {
  test("minutes and hours", () => {
    expect(readEta("Working. ETA ~15 min").eta).toBe(15);
    expect(readEta("ETA: 20 minutes").eta).toBe(20);
    expect(readEta("ETA ~1.5 h").eta).toBe(90);
  });
  test("whether it gives a reason", () => {
    expect(readEta("ETA ~15 min because the build took longer").reason).toBe(true);
    expect(readEta("ETA ~15 min, because the build took longer").reason).toBe(true);
    expect(readEta("ETA ~15 min").reason).toBe(false);
  });
  test("no ETA", () => {
    expect(readEta("Over the ETA by 5 min")).toEqual({});
    expect(readEta("nothing to say")).toEqual({});
  });
});

describe("etaWarning", () => {
  const MIN = 60_000;
  const t0 = 1_700_000_000_000;
  test("no warning before the ETA is overrun by half of it", () => {
    expect(etaWarning([{ ts: t0, eta: 40 }], t0, t0 + 59 * MIN)).toBeUndefined();
  });
  test("warns once overrun by half the ETA (ETA 40 → 20 min over)", () => {
    expect(etaWarning([{ ts: t0, eta: 40 }], t0, t0 + 60 * MIN)?.lead).toBe("Over the ETA by 20 min, may be stuck");
  });
  test("a short ETA warns after 10 min over, not half of it", () => {
    expect(etaWarning([{ ts: t0, eta: 12 }], t0, t0 + 21 * MIN)).toBeUndefined();
    expect(etaWarning([{ ts: t0, eta: 12 }], t0, t0 + 22 * MIN)?.lead).toBe("Over the ETA by 10 min, may be stuck");
  });
  test("a new ETA after an overrun replaces it only with a reason", () => {
    const late = t0 + 70 * MIN;
    const now = late + 5 * MIN;
    expect(etaWarning([{ ts: t0, eta: 40 }, { ts: late, eta: 100 }], t0, now)?.lead).toContain("Over the ETA");
    expect(etaWarning([{ ts: t0, eta: 40 }, { ts: late, eta: 100, reason: true }], t0, now)).toBeUndefined();
  });
  test("past twice the first ETA warns whatever", () => {
    const ups = [{ ts: t0, eta: 10 }, { ts: t0 + 15 * MIN, eta: 30, reason: true }];
    expect(etaWarning(ups, t0, t0 + 25 * MIN)?.lead).toBe("Over 2× the first ETA (10 min), may be stuck");
  });
  test("no ETA given, no warning", () => {
    expect(etaWarning([{ ts: t0 }], t0, t0 + 500 * MIN)).toBeUndefined();
  });
});

describe("tool catalog", () => {
  test("resolves a built-in tool in any case", () => {
    expect(resolveTools(["bash"])).toEqual({ found: [{ name: "Bash", grants: ["Bash"] }], unknown: [] });
  });
  test("resolves a connector tool by its short and its CLI name, once", () => {
    const r = resolveTools(["clickup_delete_task", "mcp__claude_ai_ClickUp__clickup_delete_task"]);
    expect(r.unknown).toEqual([]);
    expect(r.found).toHaveLength(1);
    expect(r.found[0].grants).toContain("mcp__claude_ai_ClickUp__clickup_delete_task");
  });
  test("reports unknown names and skips blanks", () => {
    expect(resolveTools(["", "  ", "teleport"])).toEqual({ found: [], unknown: ["teleport"] });
  });
  test("suggests close matches for an unknown name", () => {
    const s = suggestTools("clickup_remove_task");
    expect(s.length).toBeGreaterThan(0);
    expect(s.length).toBeLessThanOrEqual(6);
    expect(s).toContain("clickup_remove_task_link");
  });
  test("suggests nothing for a nonsense name", () => {
    expect(suggestTools("zzzz")).toEqual([]);
  });
});

describe("slack-marks topicOf", () => {
  test("status and task together", () => {
    expect(topicOf({ status: "inProgress", task: { id: "ABC-1", url: "" } })).toBe(`${STATUS_MARKS.inProgress} · ClickUp ABC-1`);
  });
  test("status only, task only, neither", () => {
    expect(topicOf({ status: "waiting" })).toBe("🟠 Waiting for response");
    expect(topicOf({ task: { id: "ABC-2", url: "" } })).toBe("ClickUp ABC-2");
    expect(topicOf({})).toBe("");
  });
  test("a status with no mark (archived) adds nothing", () => {
    expect(topicOf({ status: "archived" })).toBe("");
  });
});
