// What a long chat must still do, checked inside the page (tests/long-chat.test.ts). It's the body of an async function
// and returns what it saw. The chat "long-000001" has 2,000 messages (m0, m1, …), and `window.testSocket` is the page's socket.
const T = window.TeamApp, S = T.S, CH = "long-000001";
const box = document.getElementById("messages");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
const fire = (e) => window.testSocket.onmessage({ data: JSON.stringify({ channelId: CH, ...e }) });
const el = (id) => box.querySelector(`.msg[data-id="${id}"]`);
const ids = () => [...box.querySelectorAll(".msg")].map((x) => x.dataset.id);
const drawn = () => ids().length;
const y = (id) => Math.round(el(id).getBoundingClientRect().top);
const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight < 3;
const inView = (id) => { const r = el(id)?.getBoundingClientRect(), b = box.getBoundingClientRect(); return !!r && r.bottom > b.top && r.top < b.bottom; };
let n = 0;
const message = (o) => { const m = { id: `new${++n}`, ts: Date.now(), author: "leo", kind: "text", text: `New one ${n}`, meta: {}, ...o }; fire({ type: "message", message: m }); return m.id; };
const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await sleep(100); return !!f(); };
const settled = async () => { for (let i = 0, was = -1; i < 40 && was !== box.scrollTop; i++) (was = box.scrollTop), await sleep(150); };
const out = {};

// The setup page may open over the chat, late (a temp HOME has no Claude login): go back to the chat until it stays.
for (let i = 0; i < 200 && !(S.current && window.testSocket); i++) await sleep(100);
for (let i = 0, ok = 0; i < 80 && ok < 10; i++) {
  if (S.view === "channel" && S.current === CH) ok++;
  else (ok = 0, await T.openChannel(CH));
  await sleep(150);
}
await T.openChannel(CH);
await settled();
out.opened = { loaded: S.msgs[CH].length, drawn: drawn(), last: ids().at(-1), atEnd: atEnd() };

// Nothing but the changed message is drawn again.
{
  const before = [...box.querySelectorAll(".msg")];
  const kept = () => before.filter((x) => x.isConnected).length - before.length;
  const target = S.msgs[CH].findLast((m) => m.author === "user");
  fire({ type: "update", message: { ...target, meta: { reactions: [{ by: "leo", emoji: "🎉" }] } } });
  out.update = { replaced: -kept(), shown: el(target.id).textContent.includes("🎉") };
  fire({ type: "job", job: { ...S.channels.find((c) => c.id === CH).jobs.at(-1), id: "run1", status: "running", activity: "one", endedAt: undefined } });
  const card = message({ kind: "job", text: "", meta: { jobId: "run1", answers: "q" } });
  const words = message({ text: "On it, I started a job.", meta: { answers: "q" } });
  fire({ type: "job", job: { ...S.channels.find((c) => c.id === CH).jobs.at(-1), activity: "two" } });
  out.append = { replaced: -kept() - out.update.replaced, order: ids().slice(-2).join() === `${words},${card}`, grouped: el(card).classList.contains("cont"), card: el(card).textContent.includes("two"), atEnd: atEnd() };
}

// Scrolling up adds older messages above, without moving what you're looking at, up to the very first.
{
  let moved = 0;
  const step = async (top) => {
    const id = ids().find(inView), from = y(id), was = box.scrollTop;
    box.scrollTop = top;
    await sleep(40);
    moved = Math.max(moved, Math.abs(y(id) - from - (was - top)));
  };
  for (let i = 0; i < 60; i++) await step(box.scrollTop - 400);
  out.up = { moved, more: drawn() > 150, picture: !!el("m1880")?.querySelector("img").naturalHeight };
  const mid = ids().find(inView), at = y(mid);
  message();
  await frame();
  out.awayFromEnd = { moved: Math.abs(y(mid) - at), added: ids().at(-1) === `new${n}` };
  for (let i = 0; i < 400 && !el("m0"); i++) (box.scrollTop = 0), await frame();
  const all = ids(), days = [...box.querySelectorAll(".day")].map((d) => d.textContent);
  out.top = { all: all.length === S.msgs[CH].length, order: all.filter((x) => x[0] === "m").every((x, i) => x === `m${i}`), once: new Set(all).size === all.length, days: days.length === new Set(S.msgs[CH].map((m) => new Date(m.ts).toDateString())).size };
}

// Back at the end the older ones go again, unless you selected or opened something.
{
  await T.openChannel(CH);
  const range = document.createRange(), card = [...box.querySelectorAll(".msg .job details")][0];
  for (let i = 0; i < 4; i++) (box.scrollTop = 0), await frame();
  range.selectNodeContents(box.querySelector(".msg.in .text"));
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  const text = String(getSelection()), many = drawn();
  box.scrollTop = box.scrollHeight;
  await sleep(600);
  message();
  out.selection = { many: many > 200, kept: !!text && String(getSelection()) === text };
  getSelection().removeAllRanges();
  card.open = true;
  await sleep(100);
  const folded = card.querySelector(".text").classList.contains("clamped");
  message();
  await sleep(600);
  out.openCard = { kept: card.isConnected && card.open, folded };
  card.open = false;
  message();
  out.trimmed = { drawn: drawn(), atEnd: atEnd(), last: ids().at(-1) === `new${n}` };
}

// A folded or fully opened message in a running job's card stays so when the card is drawn again.
{
  const job = { ...S.channels.find((c) => c.id === CH).jobs.at(-1), messages: [{ id: "long", at: Date.now(), read: true, text: "Many words here. ".repeat(400) }] };
  fire({ type: "job", job });
  message({ kind: "job", text: "", meta: { jobId: job.id } });
  const get = () => [...box.querySelectorAll(`.job[data-job="${job.id}"] details`)].at(-1);
  get().open = true;
  await sleep(100);
  fire({ type: "job", job });
  const folded = get().open && get().querySelector(".text").classList.contains("clamped");
  get().querySelector(".more").click();
  fire({ type: "job", job });
  await sleep(100);
  message();
  out.jobMessage = { folded, full: get().open && !get().querySelector(".text").classList.contains("clamped") };
  get().open = false;
}

// Jumping to a message far up that isn't drawn yet: a quoted one, and a job card's request.
{
  await T.openChannel(CH);
  const absent = !el("m30");
  message({ author: "user", meta: { replyTo: { id: "m30", author: "leo", text: "old" } } });
  box.querySelector('[data-goto="m30"]').click();
  await until(() => inView("m30"));
  await settled();
  out.jump = { absent, inView: inView("m30"), flash: el("m30").classList.contains("flash") };
}

// Pictures that load during a jump or at Home don't take you back to the end, or stop the jump on its way.
{
  const load = () => box.querySelector("img").dispatchEvent(new Event("load"));
  const centred = (id) => { const r = el(id)?.getBoundingClientRect(), b = box.getBoundingClientRect(); return !!r && Math.abs((r.top + r.bottom - b.top - b.bottom) / 2) < 3; };
  const go = async (id) => {
    await T.openChannel(CH);
    await sleep(400);
    message({ author: "user", meta: { replyTo: { id, author: "leo", text: "old" } } });
    await sleep(100);
    const drawnFirst = !!el(id);
    box.querySelector(`[data-goto="${id}"]`).click();
    return drawnFirst;
  };
  const far = !(await go("m1700"));
  load();
  await sleep(700);
  const undrawn = far && centred("m1700");
  const near = await go("m1950");
  for (let i = 0; i < 60 && atEnd(); i++) await sleep(5);
  load(); // still close to the end
  message();
  await sleep(60);
  fire({ type: "job", job: { ...S.channels.find((c) => c.id === CH).jobs.at(-1), activity: "during a jump" } });
  await sleep(60);
  el(ids()[0]).style.minHeight = "900px"; // as a picture above that got its size
  await sleep(1300);
  const passing = near && centred("m1950");
  await T.openChannel(CH);
  await sleep(400);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
  load();
  await sleep(500);
  out.loadsOnTheWay = { undrawn, passing, home: box.scrollTop === 0 && inView("m0") };
}

// The browser's find: everything is drawn before its bar opens, and stays until you type again.
{
  await T.openChannel(CH);
  const few = drawn();
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true }));
  const all = drawn() === S.msgs[CH].length;
  message();
  await sleep(600);
  const held = drawn() === S.msgs[CH].length;
  box.scrollTop = box.scrollHeight;
  await frame();
  const input = document.getElementById("input");
  input.value = "a draft";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(500);
  out.find = { few: few <= 150, all, held, after: drawn() <= 150, draft: input.value };
}

// Find by the key's place: Caps Lock and a layout without Latin letters count, other shortcuts don't.
{
  const press = async (o) => {
    await T.openChannel(CH);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyF", bubbles: true, ...o }));
    return drawn() === S.msgs[CH].length;
  };
  out.findKeys = {
    caps: await press({ key: "F", ctrlKey: true }),
    hebrew: await press({ key: "כ", metaKey: true }),
    others: [await press({ key: "כ" }), await press({ key: "u", ctrlKey: true }), await press({ key: "f", ctrlKey: true, metaKey: true }), await press({ key: "F", ctrlKey: true, shiftKey: true })].some(Boolean),
  };
}

// WebKit doesn't keep the place by itself when something above changes size, so Chrome's own way of doing it is off here.
{
  await T.openChannel(CH);
  box.style.overflowAnchor = "none";
  for (let i = 0; i < 40 && drawn() < 150; i++) (box.scrollTop -= 700), await sleep(40);
  await sleep(300);
  const mid = ids().find(inView), at = y(mid);
  const late = new Image();
  late.src = `${el("m1880")?.querySelector("img")?.src || ""}?late`;
  el(ids()[0]).append(late);
  await until(() => late.naturalHeight > 0);
  await frame();
  const picture = Math.abs(y(mid) - at);
  // The view is pulled up when the thread gets shorter than where it was.
  late.remove();
  await frame();
  out.latePicture = { loaded: late.naturalHeight === 400, picture, gone: Math.abs(y(mid) - at) };
}

// Stopping a little above the end stays there when the older messages go again.
{
  const many = drawn() >= 150;
  // A running job's card, drawn again every 5 seconds, would take you to the end from here.
  for (const j of S.channels.find((c) => c.id === CH).jobs.filter((j) => j.status === "running")) fire({ type: "job", job: { ...j, status: "done", endedAt: Date.now() } });
  await frame();
  box.scrollTop = box.scrollHeight - box.clientHeight - 60;
  await sleep(900);
  box.querySelector("img").dispatchEvent(new Event("load"));
  out.aboveEnd = { many, trimmed: drawn() < 150, fromEnd: Math.round(box.scrollHeight - box.scrollTop - box.clientHeight) };
  box.style.overflowAnchor = "";
}

// A job card that's the first of its day keeps its day line when it stays because its report is open.
{
  await T.openChannel(CH);
  for (let i = 0; i < 100 && !el("m1741"); i++) (box.scrollTop = 0), await frame();
  const day = () => !!el("m1781")?.previousElementSibling?.classList.contains("day");
  const before = day();
  el("m1781").querySelector("details").open = true;
  box.scrollTop = box.scrollHeight;
  await sleep(700);
  out.dayLine = { before, first: ids()[0], after: day() };
}

// One press of Home shows the first message, one of End the last.
{
  await T.openChannel(CH);
  const press = async (key) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    await sleep(600);
    return e.defaultPrevented;
  };
  getSelection().removeAllRanges();
  document.activeElement.blur();
  const home = (await press("Home")) && inView("m0") && box.scrollTop === 0;
  const end = (await press("End")) && atEnd() && ids().at(-1) === `new${n}`;
  const input = document.getElementById("input"), e = new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true });
  input.dispatchEvent(e);
  out.homeEnd = { home, end, trimmed: drawn() < 150, typing: drawn() < 150 && atEnd() };
}

// Something changes size above what you're reading, inside the message the top edge of the view cuts through: what you read
// stays. Each shape says where the edge is, what it watches and what changes; `out.inside` has how far the watched thing moved.
{
  await T.openChannel(CH);
  const file = S.msgs[CH].find((m) => m.id === "m1880").meta.files[0], pics = (k) => Array.from({ length: k }, () => file);
  const lines = (k) => Array.from({ length: k }, (_, i) => `line ${i}`).join("\n");
  const withPic = (text, k = 1) => message({ text, meta: { files: pics(k) } });
  const plain = withPic("Under the picture."), grid = withPic("Under four pictures.", 4), only = withPic("", 1), next = message();
  const long = withPic("Many words here. ".repeat(900)), code = withPic("```\n" + lines(60) + "\n```"), table = withPic("| a | b |\n|---|---|\n" + "| 1 | 2 |\n".repeat(40));
  const base = S.channels.find((c) => c.id === CH).jobs.at(-1);
  const job = (o) => fire({ type: "job", job: { ...base, id: "shape", status: "done", report: "A report line.\n\n".repeat(80), messages: [], ...o } });
  const mail = (k) => Array.from({ length: k }, (_, i) => ({ id: `mail${i}`, at: Date.now(), read: true, text: "Look at this." }));
  job({});
  const card = message({ kind: "job", text: "", meta: { jobId: "shape" } });
  const before = withPic("The last one of its day."), dayAfter = message({ ts: Date.now() + 864e5 });
  for (let i = 0; i < 12; i++) message({ ts: Date.now() + 864e5, text: "Some words to read. ".repeat(40) });
  await until(() => [...el(plain).querySelectorAll("img")].every((i) => i.naturalHeight));
  for (const m of [long, code, table]) el(m).querySelector(".more")?.click();
  const text = (m) => el(m).querySelector(".text"), img = (m, i = 0) => el(m).querySelectorAll("img")[i];
  const small = (m, px = 60) => el(m).querySelectorAll("img").forEach((i) => (i.style.height = `${px}px`));
  const big = (m) => small(m, 260);
  const viewTop = box.getBoundingClientRect().top, at = (x) => x.getBoundingClientRect().top - viewTop;
  /** The view's edge goes `px` below the top of `edge()`; then `change` happens. */
  const shape = async (edge, px, watch, change) => {
    box.scrollTop += at(edge()) + px;
    await frame();
    const was = at(watch());
    await change();
    await frame();
    await sleep(60);
    return Math.round(Math.abs(at(watch()) - was));
  };
  const picture = async (m, edge, px, watch = edge) => {
    small(m);
    await frame();
    return shape(edge, px, watch, () => big(m));
  };
  const under = (m) => () => text(m), nextOne = () => el(next);
  out.inside = {
    justAbove: await picture(plain, under(plain), -1),
    partlyInView: await picture(plain, () => img(plain), 30, under(plain)),
    several: await picture(grid, () => img(grid, 2), 30, under(grid)),
    onlyPicture: await picture(only, nextOne, -1),
    longText: await picture(long, under(long), 1500),
    code: await picture(code, under(code), 500),
    table: await picture(table, under(table), 500),
    dayLine: await picture(before, () => el(dayAfter).previousElementSibling, -1),
    shrinks: (big(plain), await frame(), await shape(under(plain), -1, under(plain), () => small(plain))),
    redrawn: (small(plain), await frame(), await shape(under(plain), 5, under(plain), () => (fire({ type: "update", message: { ...S.msgs[CH].find((m) => m.id === plain), meta: { files: pics(1), reactions: [{ by: "leo", emoji: "🎉" }] } } }), big(plain)))),
  };
  const closed = () => el(card).querySelector(".job-f"), report = () => [...el(card).querySelectorAll("details")].at(-1);
  out.inside.closedReport = await shape(closed, -1, closed, () => job({ messages: mail(3) }));
  job({});
  report().open = true;
  await frame();
  const md = () => report().querySelector(".md");
  out.inside.openReport = await shape(md, 150, md, () => job({ messages: mail(3) }));
  // Scrolling the report itself isn't something above that moved.
  out.inside.reportScrolled = await shape(md, 150, md, async () => { md().scrollTop = 200; await frame(); big(only); });
  // Closing the report you're in, and "Show more" with only the button left in the view: neither throws you elsewhere.
  const top = () => el(card);
  out.inside.reportClosed = await shape(() => report().querySelector("summary"), 10, top, () => (report().open = false));
  const more = () => el(long).querySelector(".more");
  if (!el(long).querySelector(".clamped")) more().click();
  out.inside.showMore = await shape(more, 2, under(long), () => more().click());
}

// A picture that loads after the chat is drawn: the end stays the end.
{
  await T.openChannel(CH);
  const picture = () => el("m1996")?.querySelector("img");
  box.scrollTop = box.scrollHeight;
  await until(() => picture()?.naturalHeight > 0);
  await sleep(200);
  out.picture = { loaded: picture()?.naturalHeight > 0, atEnd: atEnd() };
}
return JSON.stringify(out);
