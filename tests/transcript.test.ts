// The transcript reader (transcript.ts): a session file in, entries out, by byte offset. Every file here is in a temp
// folder; nothing reads the real ~/.claude.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTranscript, sessionFile, subagentFile, subagents, type Entry } from "../transcript";

const FIXTURE = join(import.meta.dir, "fixtures", "transcript", "session.jsonl");
const SID = "11111111-2222-4333-8444-555555555555";
let tmp = "";
let n = 0;
beforeAll(() => void (tmp = mkdtempSync(join(tmpdir(), "harmonia-tx-"))));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const fresh = (content = "") => {
  const f = join(tmp, `s${n++}.jsonl`);
  writeFileSync(f, content);
  return f;
};
const user = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n";
const says = (text: string) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }) + "\n";
const texts = (es: Entry[]) => es.filter((e) => e.k === "text" || e.k === "prompt").map((e: any) => e.text);

test("a session file becomes its entries, in order, and only those", async () => {
  const p = await readTranscript(FIXTURE);
  expect(p.entries.map((e) => e.k)).toEqual(["prompt", "text", "tool", "result", "tool", "result", "compact", "text"]);
  expect(texts(p.entries)).toEqual(["Fix the bug in team.ts", "looking at **team.ts**", "all done"]); // no thinking, no sidechain, no isMeta
  const [t1, t2] = p.entries.filter((e) => e.k === "tool") as Extract<Entry, { k: "tool" }>[];
  expect(t1).toMatchObject({ id: "toolu_1", name: "Bash", summary: "grep -n sessionId runner.ts" });
  expect(t2).toMatchObject({ id: "toolu_2", name: "read_job" }); // mcp__team__ is dropped
  const [r1, r2] = p.entries.filter((e) => e.k === "result") as Extract<Entry, { k: "result" }>[];
  expect([r1.id, r1.isError, r1.more]).toEqual(["toolu_1", false, 0]);
  expect([r2.id, r2.isError, r2.text]).toEqual(["toolu_2", true, "boom\n[image]"]);
  expect(p.start).toBe(0);
  expect(p.offset).toBe(readFileSync(FIXTURE).length);
});

test("polling by offset gives each line once, and a half-written line waits", async () => {
  const f = fresh(user("one") + says("two"));
  let p = await readTranscript(f);
  expect(texts(p.entries)).toEqual(["one", "two"]);
  let at = p.offset;
  appendFileSync(f, says("three").slice(0, 25)); // no newline yet
  p = await readTranscript(f, at);
  expect(p.entries).toEqual([]);
  expect(p.offset).toBe(at);
  appendFileSync(f, says("three").slice(25) + says("four"));
  p = await readTranscript(f, at);
  expect(texts(p.entries)).toEqual(["three", "four"]);
  at = p.offset;
  expect((await readTranscript(f, at)).entries).toEqual([]);
});

test("a multi-byte character split across two writes comes out whole", async () => {
  const line = Buffer.from(says("שלום 👋 héllo"));
  const f = fresh("");
  const cut = line.indexOf(Buffer.from("👋")) + 2; // inside the emoji
  appendFileSync(f, line.subarray(0, cut));
  let p = await readTranscript(f, 0);
  expect(p.entries).toEqual([]);
  appendFileSync(f, line.subarray(cut));
  p = await readTranscript(f, 0);
  expect(texts(p.entries)).toEqual(["שלום 👋 héllo"]);
});

test("a big file opens at its end, and Load earlier walks back with no gaps or repeats", async () => {
  const filler = "x".repeat(900);
  const lines = Array.from({ length: 6000 }, (_, i) => says(`line ${i} ${filler}`)); // about 5.5 MB
  const f = fresh(lines.join(""));
  let p = await readTranscript(f);
  expect(p.start).toBeGreaterThan(0);
  expect(p.entries.length).toBeLessThan(6000);
  expect((p.entries.at(-1) as any).text.startsWith("line 5999")).toBe(true);
  const seen: string[] = texts(p.entries).reverse();
  while (p.start > 0) {
    p = await readTranscript(f, undefined, p.start);
    seen.push(...texts(p.entries).reverse());
  }
  expect(seen.length).toBe(6000);
  expect(seen.map((t) => Number(t.split(" ")[1]))).toEqual(Array.from({ length: 6000 }, (_, i) => 5999 - i));
});

test("a line of several MB is read and clipped; one over the limit is skipped, and what follows is not lost", async () => {
  const big = "y".repeat(3 << 20);
  const tooBig = "z".repeat(9 << 20);
  const f = fresh(
    user("before") +
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: big }] } }) + "\n" +
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: tooBig }] } }) + "\n" +
      says("after"),
  );
  const first = await readTranscript(f, 0);
  // Reading by offset from the start in 1 MB windows: it must still get through, never loop on the long lines.
  let all = first.entries;
  let at = first.offset;
  for (let i = 0; i < 10 && at < first.size; i++) {
    const p = await readTranscript(f, at);
    all = all.concat(p.entries);
    expect(p.offset).toBeGreaterThan(at);
    at = p.offset;
  }
  expect(at).toBe(first.size);
  const res = all.find((e) => e.k === "result") as Extract<Entry, { k: "result" }>;
  expect(res.text.length).toBe(2000);
  expect(res.more).toBe((3 << 20) - 2000);
  expect(all.some((e) => e.k === "note" && /too long/.test(e.text))).toBe(true);
  expect(texts(all)).toEqual(["before", "after"]);
});

test("a giant line still being written is left alone until its newline comes", async () => {
  const f = fresh(user("a"));
  const start = (await readTranscript(f)).offset;
  appendFileSync(f, '{"type":"assistant","message":{"content":[{"type":"text","text":"' + "q".repeat(10 << 20));
  const p = await readTranscript(f, start);
  expect(p.entries).toEqual([]);
  expect(p.offset).toBe(start);
});

test("an offset past the end (the file was replaced) starts over from the end, marked as a reset", async () => {
  const f = fresh(user("new"));
  const p = await readTranscript(f, 99_999);
  expect(p.reset).toBe(true);
  expect(texts(p.entries)).toEqual(["new"]);
});

test("a bad line, unknown records and an empty file are fine", async () => {
  expect((await readTranscript(fresh(""))).entries).toEqual([]);
  const p = await readTranscript(fresh("{oops\n\n" + JSON.stringify({ type: "mystery", x: 1 }) + "\n" + JSON.stringify({ type: "user", message: null }) + "\n" + user("ok")));
  expect(texts(p.entries)).toEqual(["ok"]);
});

test("escape codes and NULs are removed, and nothing is turned into markup here", async () => {
  const hostile = '\x1b[31mred\x1b[0m\x00 <script>alert(1)</script> <img src=x onerror=alert(1)> </pre> [x](javascript:alert(1)) שלום';
  const p = await readTranscript(fresh(says(hostile)));
  expect(texts(p.entries)).toEqual(['red <script>alert(1)</script> <img src=x onerror=alert(1)> </pre> [x](javascript:alert(1)) שלום']);
});

test("long text, tool input and summaries are clipped, with the cut counted", async () => {
  const input = { command: "c".repeat(5000), pad: "p".repeat(5000) };
  const f = fresh(
    says("t".repeat(30_000)) + JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: "Bash", input }] } }) + "\n",
  );
  const p = await readTranscript(f);
  const [text, tool] = p.entries as any[];
  expect(text.text.length).toBe(20_000);
  expect(tool.input.length).toBe(4000);
  expect(tool.summary.length).toBeLessThanOrEqual(160);
});

test("a subagent's own file is read when asked, and its lines are skipped in the main one", async () => {
  const root = join(tmp, "sub-root");
  const dir = join(root, "-proj");
  mkdirSync(join(dir, SID, "subagents"), { recursive: true });
  const main = join(dir, `${SID}.jsonl`);
  writeFileSync(main, says("main"));
  writeFileSync(join(dir, SID, "subagents", "agent-abc123def.meta.json"), JSON.stringify({ toolUseId: "toolu_s" }));
  writeFileSync(join(dir, SID, "subagents", "agent-abc123def.jsonl"), JSON.stringify({ type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "inner" }] } }) + "\n");
  writeFileSync(join(dir, SID, "subagents", "agent-bad.meta.json"), "{not json");
  const file = sessionFile("/anywhere", SID, root)!;
  expect(subagents(file)).toEqual({ toolu_s: "abc123def" });
  expect(texts((await readTranscript(file)).entries)).toEqual(["main"]);
  const inner = subagentFile(file, "abc123def", root)!;
  expect(texts((await readTranscript(inner, undefined, undefined, true)).entries)).toEqual(["inner"]);
  expect(texts((await readTranscript(inner)).entries)).toEqual([]); // not a subagent page: sidechain skipped
  for (const bad of ["../x", "abc/../def", "abc123def.jsonl", "", "a", "nope000000"]) expect(subagentFile(file, bad, root)).toBeUndefined();
  // A symlinked subagent file pointing out of the projects folder is refused.
  const outside = fresh(says("secret"));
  symlinkSync(outside, join(dir, SID, "subagents", "agent-linked000.jsonl"));
  expect(subagentFile(file, "linked000", root)).toBeUndefined();
});

test("a session file is found by its folder, or by looking, and never outside the projects folder", () => {
  const root = join(tmp, "root");
  mkdirSync(join(root, "-Users-me-code"), { recursive: true });
  mkdirSync(join(root, "-other-folder"), { recursive: true });
  const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  writeFileSync(join(root, "-Users-me-code", `${a}.jsonl`), "");
  writeFileSync(join(root, "-other-folder", `${b}.jsonl`), "");
  expect(sessionFile("/Users/me/code", a, root)).toContain(`-Users-me-code`); // a folder name that starts with "-"
  expect(sessionFile("/changed/since", b, root)).toContain("-other-folder"); // the channel's folder changed: scan
  expect(sessionFile("/Users/me/code", "cccccccc-cccc-4ccc-8ccc-cccccccccccc", root)).toBeUndefined();
  for (const bad of ["../../etc/passwd", `${a}/../${b}`, `${a}.jsonl`, "", "j1", `${a}\0`]) expect(sessionFile("/Users/me/code", bad, root)).toBeUndefined();
  // A folder in the projects folder that is a link to somewhere else is not followed out.
  const elsewhere = join(tmp, "elsewhere");
  mkdirSync(elsewhere);
  const c = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  writeFileSync(join(elsewhere, `${c}.jsonl`), "");
  symlinkSync(elsewhere, join(root, "-linked"));
  expect(sessionFile("/linked", c, root)).toBeUndefined();
  // A file that goes away is not remembered.
  rmSync(join(root, "-other-folder", `${b}.jsonl`));
  expect(sessionFile("/changed/since", b, root)).toBeUndefined();
});

test("a file over 1 MB is read on, page after page, until the offset reaches the size", async () => {
  const lines = Array.from({ length: 300 }, (_, i) => says(`line ${i} ${"x".repeat(10_000)}`)); // 3 MB
  const f = fresh(lines.join(""));
  const first = await readTranscript(f, 0);
  expect(first.offset).toBeLessThan(first.size); // one request doesn't give it all: the page must ask again
  expect(first.entries.length).toBeLessThan(300);
  const got = [...first.entries];
  let at = first.offset;
  for (let i = 0; i < 10 && at < first.size; i++) {
    const p = await readTranscript(f, at);
    expect(p.offset).toBeGreaterThan(at);
    got.push(...p.entries);
    at = p.offset;
  }
  expect(at).toBe(first.size);
  expect(texts(got).map((t) => t.split(" ")[1])).toEqual(Array.from({ length: 300 }, (_, i) => String(i)));
});

test("Load earlier steps over a line longer than MAX_LINE, with a note, and then goes on", async () => {
  const f = fresh(user("start") + says("before the long one") + says("x".repeat(9 << 20)) + says("after one") + says("after two"));
  const tail = await readTranscript(f);
  expect(texts(tail.entries)).toEqual(["after one", "after two"]); // the long line isn't in the tail
  expect(tail.start).toBeGreaterThan(0);
  const skip = await readTranscript(f, undefined, tail.start);
  expect(skip.entries).toHaveLength(1);
  expect(skip.entries[0]).toMatchObject({ k: "note" });
  expect(skip.start).toBeLessThan(tail.start);
  expect(skip.offset).toBe(tail.start);
  const rest = await readTranscript(f, undefined, skip.start);
  expect(texts(rest.entries)).toEqual(["start", "before the long one"]);
  expect(rest.start).toBe(0);
});

test("Load earlier shows a 3 MB tool result, the way live reading does, so its call isn't left without a result", async () => {
  const call = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_big", name: "Bash", input: { command: "cat big" } }] } }) + "\n";
  const res = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_big", content: "z".repeat(3 << 20) }] } }) + "\n";
  const f = fresh(call + res + says("a") + says("b"));
  const tail = await readTranscript(f);
  expect(texts(tail.entries)).toEqual(["a", "b"]); // the 3 MB line is before the tail
  const page = await readTranscript(f, undefined, tail.start);
  expect(page.entries.map((e) => e.k)).toEqual(["result"]);
  expect(page.entries[0]).toMatchObject({ k: "result", id: "toolu_big" });
  expect((page.entries[0] as any).more).toBeGreaterThan(0);
  const first = await readTranscript(f, undefined, page.start);
  expect(first.entries.map((e) => e.k)).toEqual(["tool"]);
});

test("a file shorter than the offset asked for is answered with its end and a reset, not a note in the middle of the list", async () => {
  const f = fresh(user("one") + says("two") + says("three"));
  const first = await readTranscript(f);
  writeFileSync(f, user("new") + says("file")); // replaced by a shorter one
  const p = await readTranscript(f, first.offset);
  expect(p.reset).toBe(true);
  expect(texts(p.entries)).toEqual(["new", "file"]);
  expect(p.entries.some((e) => e.k === "note")).toBe(false);
  expect((await readTranscript(f, p.offset)).reset).toBeUndefined();
});

test("a UTF-8 byte order mark doesn't hide the first line", async () => {
  const p = await readTranscript(fresh("\uFEFF" + user("first") + says("second")));
  expect(texts(p.entries)).toEqual(["first", "second"]);
});

test("each entry says the byte its line begins at, so a page can be cut between lines", async () => {
  const a = user("héllo ☃");
  const f = fresh(a + says("two") + says("three"));
  const p = await readTranscript(f);
  const ats = p.entries.map((e) => e.at);
  expect(ats).toEqual([0, Buffer.byteLength(a), Buffer.byteLength(a) + Buffer.byteLength(says("two"))]);
  const rest = await readTranscript(f, undefined, ats[2]); // "Load earlier" from the third line's byte meets the second's end
  expect(texts(rest.entries)).toEqual(["héllo ☃", "two"]);
});

test("a last line that is whole JSON shows even with no newline after it; a half one waits", async () => {
  const f = fresh(user("one") + says("two").trimEnd());
  const p = await readTranscript(f);
  expect(texts(p.entries)).toEqual(["one", "two"]);
  expect(p.offset).toBe(readFileSync(f).length);
  appendFileSync(f, "\n");
  expect((await readTranscript(f, p.offset)).entries).toEqual([]);
  const g = fresh(user("one") + says("half").slice(0, 30));
  const q = await readTranscript(g);
  expect(texts(q.entries)).toEqual(["one"]);
});

test("each entry carries its line's own time, and none where the line has none", async () => {
  const at = "2026-11-29T23:59:00Z";
  const file = join(mkdtempSync(join(tmpdir(), "harmonia-tx-ts-")), "s.jsonl");
  const rows = [
    { type: "user", timestamp: at, isCompactSummary: true, message: { role: "user", content: "x" } },
    { type: "user", timestamp: at, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "untimed" }] } },
  ];
  writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  const { entries } = await readTranscript(file);
  expect(entries.map((e) => [e.k, "ts" in e ? e.ts : undefined])).toEqual([["compact", at], ["result", at], ["text", undefined]]);
  rmSync(join(file, ".."), { recursive: true, force: true });
});
