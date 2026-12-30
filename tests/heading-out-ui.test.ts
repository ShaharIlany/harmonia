// The "Heading out" bar and list (public/heading-out.js), with just enough of a page around it.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function page(headingOut: object, api = async (): Promise<object> => ({})) {
  const els = new Map<string, any>();
  const el = (id: string) => {
    if (!els.has(id)) {
      const classes = new Set<string>();
      els.set(id, {
        textContent: "", innerHTML: "", hidden: false, open: false, children: [], classes,
        classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) },
        setAttribute() {}, querySelectorAll: () => [], showModal() { this.open = true; }, close() { this.open = false; },
        on: {} as Record<string, () => void>,
        addEventListener(type: string, fn: () => void) { this.on[type] = fn; },
      });
    }
    return els.get(id);
  };
  const win: any = {
    TeamApp: {
      S: { headingOut, channels: [], roster: [{ id: "emily", name: "Emily" }] },
      $: el, api, esc: (s: string) => s, byId: (id: string) => (id === "emily" ? { name: "Emily" } : undefined),
      toast() {}, openChannel() {}, chLabel: () => "", currentChannel: () => undefined,
    },
  };
  new Function("window", "document", readFileSync(join(import.meta.dir, "..", "public", "heading-out.js"), "utf8"))(win, {});
  win.HeadingOut.render();
  return { el, green: () => el("out-bar").classes.has("ok"), text: () => el("out-text").textContent as string, openList: () => el("out-open").on.click() };
}
const item = (o: object) => ({ id: "1", channelId: "c", chat: "#shop", agentId: "emily", kind: "job", what: "Job j1: Fix", where: "x", state: "paused", ...o });

test("green only when everything has stopped and the list is on disk", () => {
  const done = page({ on: true, sendTo: "emily", items: [item({})] });
  expect(done.green()).toBe(true);
  expect(done.text()).toBe("All saved, safe to close");
  expect(page({ on: true, sendTo: "emily", items: [item({ state: "saving" })] }).green()).toBe(false);

  const unsaved = page({ on: true, sendTo: "emily", unsaved: true, items: [item({})] });
  expect(unsaved.green()).toBe(false);
  expect(unsaved.text()).toContain("Couldn't save the list");
  expect(page({ on: true, sendTo: "emily", unsaved: true, items: [] }).green()).toBe(false);
});

test("a list that couldn't be read says so, with the copy's name", () => {
  const p = page({ on: true, sendTo: "emily", damaged: "heading-out.json.corrupt-1", items: [] });
  expect(p.green()).toBe(false);
  expect(p.text()).toContain("couldn't be read");
  p.openList();
  expect(p.el("out-hint").textContent).toContain("heading-out.json.corrupt-1");
  expect(p.el("out-resume").textContent).toBe("Back on");
});

test("a failed job says Failed, and a message nobody has yet names nobody", () => {
  const p = page({ on: true, sendTo: "emily", items: [item({ state: "failed" }), item({ kind: "message", agentId: "", what: "A message" })] });
  p.openList();
  const html = p.el("out-list").innerHTML;
  expect(html).toContain(">Failed<");
  expect(html).not.toContain("Finished by itself");
  expect(html).toContain("Nobody yet");
});

test("what couldn't be resumed has a Close button, and nothing else to press", async () => {
  const p = page({ on: true, sendTo: "emily", items: [item({})] }, async () => ({ skipped: ["#shop: Job j1 (the chat is archived)"] }));
  p.openList();
  p.el("out-resume").on.click();
  await Bun.sleep(1);
  expect(p.el("out-title").textContent).toContain("except for these");
  expect(p.el("out-foot").hidden).toBe(false);
  expect(p.el("out-resume").hidden).toBe(true);
  expect(p.el("out-send-row").hidden).toBe(true);
  p.openList();
  expect(p.el("out-resume").hidden).toBe(false);
});

test("the bar says it too when something was closed without being saved", () => {
  const p = page({ on: true, sendTo: "emily", items: [item({}), item({ state: "failed", lost: true })] });
  expect(p.green()).toBe(true);
  expect(p.text()).toBe("All closed, safe to close. 1 not saved");
});

test("\"Show more\" goes under a long last message, not beside it", () => {
  const css = readFileSync(join(import.meta.dir, "../public/style.css"), "utf8");
  expect(css.match(/^\.msg\.sys \{(.*)\}/m)![1]).toContain("flex-direction: column");
});
