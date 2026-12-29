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
