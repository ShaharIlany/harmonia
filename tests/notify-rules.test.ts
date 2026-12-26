// What notifies and with what words (public/notify-rules.js): the page's notifications and the phone's pushes share it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NotifyRules, type NotifyContext } from "../notify-rules";
import type { Job, Message } from "../store";

const leo = { name: "Leo", avatar: "🦁" };
const launch = { name: "launch", dm: undefined, label: "#launch" };
const dm = { name: "dm-leo", dm: "leo", label: "Leo" };
const ctx = (over: Partial<NotifyContext> = {}): NotifyContext => ({ user: "Alex", teammate: leo, channel: launch, level: "all", muted: false, looking: false, ...over });
type Said = Pick<Message, "kind" | "text" | "meta">;
const text = (t: string, over: Partial<Said> = {}): Said => ({ kind: "text", text: t, ...over });
const permission: Said = { kind: "permission", text: "", meta: { permission: { agentId: "leo", tool: "Bash", rule: "Bash", summary: "ls", status: "pending" } } };
const tools: Said = {
  kind: "tools",
  text: "",
  meta: { toolRequest: { agentId: "leo", tools: [{ name: "Figma", grants: [] }, { name: "Slack", grants: [] }], reason: "to read the design", status: "pending" } },
};
const { forMessage, forJob, plain } = NotifyRules;

describe("messages", () => {
  test("a reply notifies, plainly", () => {
    expect(forMessage(text("**Done**, see `a.ts`"), ctx())).toEqual({ title: "🦁 Leo · #launch", body: "Done , see a.ts", urgent: false, category: "MESSAGE" });
    expect(forMessage({ text: "hi" }, ctx())?.body).toBe("hi"); // older messages have no kind
  });
  test("an @mention of you is urgent, in any case, and only as a whole word", () => {
    expect(forMessage(text("@alex which one?"), ctx())).toEqual({ title: "🦁 Leo needs you · #launch", body: "@alex which one?", urgent: true, category: "MESSAGE" });
    expect(forMessage(text("@Alexandra which one?"), ctx())?.urgent).toBe(false);
  });
  test("a DM, or a channel that isn't known, isn't named", () => {
    expect(forMessage(text("hi"), ctx({ channel: dm }))?.title).toBe("🦁 Leo");
    expect(forMessage(text("hi"), ctx({ channel: undefined }))?.title).toBe("🦁 Leo");
    expect(forMessage(permission, ctx({ channel: dm }))?.title).toBe("🦁 Leo needs your OK");
  });
  test("a permission says the whole command, and says so when it can't", () => {
    const long = "git log --oneline --decorate --graph --all -- " + "src/some/quite/long/path ".repeat(3).trim();
    const cut = { ...permission, meta: { permission: { ...permission.meta!.permission!, rule: `Bash(${long})`, summary: `Bash: ${long.slice(0, 73)}…` } } };
    expect(forMessage(cut, ctx())).toMatchObject({ body: `wants to use Bash: ${long}`, category: "PERMISSION" });
    const huge = "echo " + "x".repeat(400);
    const over = { ...permission, meta: { permission: { ...permission.meta!.permission!, rule: `Bash(${huge})`, summary: "Bash: echo xxx…" } } };
    const n = forMessage(over, ctx());
    expect([n?.category, n?.body.length, n?.body.endsWith("…")]).toEqual(["PERMISSION_LONG", 180, true]);
    // Another tool's summary is all there is: one that was cut can't be allowed unseen either.
    const read = { ...permission, meta: { permission: { ...permission.meta!.permission!, tool: "Read", rule: "Read", summary: "Read: /a/very/long/pa…" } } };
    expect(forMessage(read, ctx())?.category).toBe("PERMISSION_LONG");
    expect(NotifyRules.asked({ tool: "Bash", rule: "Bash(ls\n-la)", summary: "Bash: ls" })).toBe("Bash: ls\n-la");
    expect(NotifyRules.asked({ tool: "WebFetch", rule: "WebFetch", summary: "https://example.com" })).toBe("WebFetch: https://example.com");
  });

  test("permission and tool cards say what is asked", () => {
    expect(forMessage(permission, ctx())).toEqual({ title: "🦁 Leo needs your OK · #launch", body: "wants to use Bash: ls", urgent: true, category: "PERMISSION" });
    // Not PERMISSION: a tool request is answered by another route than Allow and Deny.
    expect(forMessage(tools, ctx())).toEqual({ title: "🦁 Leo asks for a tool · #launch", body: "Figma, Slack: to read the design", urgent: true, category: "MESSAGE" });
  });
  test("an error says so and isn't urgent, even when it names you", () => {
    expect(forMessage(text("API *down*", { kind: "error" }), ctx())).toEqual({ title: "⚠️ Leo hit an error · #launch", body: "API down", urgent: false, category: "MESSAGE" });
    expect(forMessage(text("@Alex down", { kind: "error" }), ctx({ level: "mentions" }))?.urgent).toBe(false);
  });
  test("your own and the system's messages, status lines, job cards and interim lines stay quiet", () => {
    expect(forMessage(text("hi"), ctx({ teammate: undefined }))).toBeNull();
    expect(forMessage(text("@Alex", { kind: "status" }), ctx())).toBeNull();
    expect(forMessage(text("@Alex", { kind: "job" }), ctx())).toBeNull();
    expect(forMessage(text("@Alex checking…", { meta: { interim: true } }), ctx())).toBeNull();
  });
  test("nothing while you're looking at the channel", () => {
    for (const m of [text("@Alex hi"), permission, tools]) expect(forMessage(m, ctx({ looking: true }))).toBeNull();
  });
  test("mentions: only what is for you; off: nothing", () => {
    const level = (l: NotifyContext["level"]) => [text("hi"), text("oops", { kind: "error" }), text("@Alex hi"), permission, tools].map((m) => !!forMessage(m, ctx({ level: l })));
    expect(level("all")).toEqual([true, true, true, true, true]);
    expect(level("mentions")).toEqual([false, false, true, true, true]);
    expect(level("off")).toEqual([false, false, false, false, false]);
  });
  test("a muted channel only lets through a teammate that is stuck", () => {
    const muted = (l: NotifyContext["level"]) => [text("hi"), text("oops", { kind: "error" }), text("@Alex hi"), permission, tools].map((m) => !!forMessage(m, ctx({ level: l, muted: true })));
    expect(muted("all")).toEqual([false, false, false, true, true]);
    expect(muted("mentions")).toEqual([false, false, false, true, true]);
    expect(muted("off")).toEqual([false, false, false, false, false]);
  });
  test("a long message is cut to 180 characters", () => {
    expect(forMessage(text("a".repeat(180)), ctx())?.body).toBe("a".repeat(180));
    expect(forMessage(text("a".repeat(181)), ctx())?.body).toBe("a".repeat(179) + "…");
  });
});

describe("jobs", () => {
  const running = { status: "running" as const };
  const job = (status: Job["status"], title = "Fix the login page") => ({ id: "J-12", title, status });
  test("a job that stops running says how it ended", () => {
    const said = (s: Job["status"]) => forJob(running, job(s), ctx());
    expect(said("done")).toEqual({ title: "🦁 J-12 finished · #launch", body: "Fix the login page", urgent: false, category: "JOB" });
    expect(said("stopped")).toMatchObject({ title: "🦁 J-12 stopped · #launch", urgent: false });
    expect(said("failed")).toMatchObject({ title: "🦁 J-12 failed · #launch", urgent: true });
    expect(said("blocked")).toMatchObject({ title: "🦁 J-12 needs permission · #launch", urgent: true });
    expect(forJob(running, job("paused" as Job["status"]), ctx())?.title).toBe("🦁 J-12 paused · #launch");
  });
  test("only that change notifies", () => {
    expect(forJob(null, job("done"), ctx())).toBeNull();
    expect(forJob(undefined, job("done"), ctx())).toBeNull();
    expect(forJob({ status: "blocked" }, job("done"), ctx())).toBeNull();
    expect(forJob(running, job("running"), ctx())).toBeNull();
    expect(forJob(running, job("done"), ctx({ looking: true }))).toBeNull();
  });
  test("mentions and off leave jobs out; a muted channel lets through a blocked one", () => {
    for (const level of ["mentions", "off"] as const) expect(forJob(running, job("blocked"), ctx({ level }))).toBeNull();
    expect(forJob(running, job("failed"), ctx({ muted: true }))).toBeNull();
    expect(forJob(running, job("blocked"), ctx({ muted: true }))).not.toBeNull();
  });
  test("a DM is named, an unknown teammate or channel isn't, and a long title is cut", () => {
    expect(forJob(running, job("done"), ctx({ channel: dm }))?.title).toBe("🦁 J-12 finished · Leo");
    expect(forJob(running, job("done"), ctx({ teammate: undefined, channel: undefined }))?.title).toBe("J-12 finished");
    expect(forJob(running, job("done", "b".repeat(200)), ctx())?.body).toHaveLength(180);
  });
});

test("plain takes the markdown out", () => {
  expect(plain("# Plan\n\n```ts\nx\n```\n> *a* | _b_\n|:---|---:|\nok")).toBe("Plan [code] a b ok");
});

test("the page shows what the rules say, and gives the app what its buttons need", () => {
  const shown: any[] = [];
  let permissionState = "granted";
  class Notification {
    static get permission() {
      return permissionState;
    }
    constructor(title: string, o: any) {
      shown.push({ title, body: o.body, data: o.data });
    }
  }
  const select: any = { addEventListener: (_: string, f: any) => (select.change = f) };
  const win: Record<string, any> = {
    Notification,
    __teamAppActive: true,
    TeamApp: {
      S: { user: "Alex", view: "channel", current: "c2", channels: [{ id: "c1", name: "launch" }, { id: "c2", name: "other" }] },
      $: () => select,
      store: { get: () => null, set: () => {} },
      muted: new Set(),
      byId: (id: string) => (id === "leo" ? leo : undefined),
      chLabel: (c: any) => `#${c.name}`,
      openChannel: () => {},
    },
  };
  const page = (f: string) => new Function("window", "document", "Notification", readFileSync(join(import.meta.dir, "..", "public", f), "utf8"))(win, { hidden: false, hasFocus: () => true }, Notification);
  page("notify-rules.js");
  page("notifications.js");
  const N = win.Notifications;
  N.notify("c1", { id: "m1", author: "leo", ...permission });
  N.notify("c2", { id: "m2", author: "leo", ...text("you're looking at this one") });
  N.notify("c1", { id: "m3", author: "user", ...text("mine") });
  N.notifyJob("c1", { status: "running" }, { id: "J-1", agentId: "leo", title: "Fix it", status: "done" });
  expect(shown).toEqual([
    { title: "🦁 Leo needs your OK · #launch", body: "wants to use Bash: ls", data: { channel: "c1", urgent: true, category: "PERMISSION", message: "m1" } },
    { title: "🦁 J-1 finished · #launch", body: "Fix it", data: { channel: "c1", urgent: false, category: "JOB" } },
  ]);
  permissionState = "denied";
  N.notify("c1", { id: "m4", author: "leo", ...permission });
  permissionState = "granted";
  select.change({ target: { value: "off" } });
  N.notify("c1", { id: "m5", author: "leo", ...permission });
  expect(shown).toHaveLength(2);
});
