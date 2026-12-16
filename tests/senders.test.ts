// senders.ts on its own: a damaged hash in senders.json is skipped, not a 500 for every sender.
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// The data folder is a temp one (tests/setup.ts); senders.ts reads its file there when it loads.
const { DATA } = await import("../paths");
const FILE = join(DATA, "senders.json");
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
writeFileSync(
  FILE,
  JSON.stringify([
    { id: "aaaaaaaa", name: "Cut off", tokenHash: hash("hmn_one").slice(0, 20), createdAt: 1, tokenAt: 1 },
    { id: "bbbbbbbb", name: "No hash", createdAt: 1, tokenAt: 1 },
    { id: "cccccccc", name: "Good", tokenHash: hash("hmn_two"), createdAt: 1, tokenAt: 1 },
  ]),
);
const { senderForToken } = await import("../senders");
afterAll(() => rmSync(FILE, { force: true }));

test("a cut-off or missing hash is skipped, and the other senders still get in", () => {
  expect(senderForToken("hmn_two")?.name).toBe("Good");
  expect(senderForToken("hmn_one")).toBeUndefined();
  expect(senderForToken("hmn_nope")).toBeUndefined();
});
