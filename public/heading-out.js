// "Heading out" (heading-out.ts): the button by the theme, the bar over every view, and the list with the two ways back.
(() => {
  const { S, $, api, esc, byId, toast, openChannel, chLabel, currentChannel } = window.TeamApp;
  const dialog = $("out-dialog");
  const STATE = { saving: "Saving…", paused: "Stopped", cut: "Cut off", done: "Finished by itself", failed: "Failed", card: "Waiting for your OK" };
  let picked = ""; // the select's agent, once you've touched it: an update mustn't put it back
  let leftOut = null; // what "Resume everything" couldn't resume, until the list closes

  const out = () => S.headingOut || { on: false, items: [] };
  const saving = () => out().items.filter((i) => i.state === "saving").length;

  // Never green then: closing now would lose something, or already has.
  const trouble = () => (out().unsaved ? "Couldn't save the list: don't close Harmonia yet" : out().damaged ? `${out().items.length ? "Part of the" : "The"} list of what stopped couldn't be read` : "");

  function barText() {
    if (trouble()) return trouble();
    const all = out().items.length;
    const n = saving();
    if (n) return `Heading out: ${all - n} of ${all} stopped, ${n} still saving`;
    // The same ones the last message in the chat names (allClosedText).
    const lost = out().items.filter((i) => i.lost).length;
    return lost ? `All closed, safe to close. ${lost} not saved` : "All saved, safe to close";
  }

  function render() {
    const { on, items } = out();
    // The bar takes its height from the thread: keep the end in view if you were there.
    const thread = $("messages");
    const atEnd = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 2;
    $("app").classList.toggle("heading-out", on);
    const btn = $("out-btn");
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on ? "Heading out is on: show the list" : "Heading out: save what the teammates are doing and pause it all";
    $("out-bar").hidden = !on;
    $("out-bar").classList.toggle("ok", on && !saving() && !trouble());
    $("out-bar").classList.toggle("bad", on && !!trouble());
    // Only when it changed: a screen reader reads it out each time.
    if (on && $("out-text").textContent !== barText()) $("out-text").textContent = barText();
    if (atEnd) thread.scrollTop = thread.scrollHeight;
    const c = currentChannel();
    if (c) $("input").placeholder = placeholder(c);
    if (dialog.open && !leftOut) on ? renderList(items) : dialog.close();
  }

  const placeholder = (c) => (out().on ? "Heading out, agents will only answer briefly" : `Message ${chLabel(c)}`);

  function row(i) {
    const c = S.channels.find((x) => x.id === i.channelId);
    const t = byId(i.agentId);
    const state = i.resumed ? "Resumed" : i.unsure ? "May not be finished" : STATE[i.state];
    const where = i.where.length > 220 ? `<details data-id="${i.id}"><summary dir="auto">${esc(i.where.slice(0, 200))}…</summary><div dir="auto">${esc(i.where)}</div></details>` : `<div dir="auto">${esc(i.where)}</div>`;
    return `<li>
      <div class="out-top">
        ${c ? `<button type="button" class="out-chat" data-out-open="${c.id}">${esc(chLabel(c))}</button>` : `<span class="out-chat">${esc(i.chat)}</span>`}
        <span class="out-who">${esc(t ? t.name : i.agentId || "Nobody yet")}</span>
        <span class="badge${i.state === "saving" || i.state === "card" || i.state === "failed" || i.unsure ? " warn" : ""}">${state}</span>
      </div>
      <div class="out-what" dir="auto">${esc(i.what)}</div>
      <div class="out-where">${where}</div>
      ${i.unsure && !i.resumed ? `<label class="out-continue"><input type="checkbox" data-out-continue="${i.id}"${i.carryOn ? " checked" : ""}> Continue it when you're back</label>` : ""}
    </li>`;
  }

  function renderList(items) {
    const n = saving();
    const nothing = !items.some((i) => i.state !== "done" || i.carryOn);
    const opened = new Set([...$("out-list").querySelectorAll("details[open]")].map((d) => d.dataset.id));
    const focus = document.activeElement?.closest?.("#out-list li");
    const box = document.activeElement?.matches?.("[data-out-continue]");
    const at = focus ? [...$("out-list").children].indexOf(focus) : -1;
    $("out-title").textContent = barText();
    $("out-hint").textContent = out().unsaved
      ? "The disk may be full. Harmonia tries again every few seconds. If it closes before that works, this list is lost."
      : out().damaged
      ? `Look in the chats for jobs that stopped and aren't listed here. The damaged list is in Harmonia's data folder, as ${out().damaged}.`
      : items.length
      ? "The list waits here, also after a restart, until you're back."
      : "Nothing was running. It stays on until you're back.";
    $("out-list").innerHTML = items.map(row).join("");
    for (const d of $("out-list").querySelectorAll("details")) d.open = opened.has(d.dataset.id);
    if (at >= 0) $("out-list").children[at]?.querySelector(box ? "input" : "button, summary")?.focus();
    $("out-saving").hidden = !n;
    $("out-saving").textContent = `${n} still saving. Resuming lets ${n > 1 ? "them" : "it"} go on; sending the list stops ${n > 1 ? "them" : "it"} right away.`;
    $("out-resume").textContent = nothing ? "Back on" : "Resume everything";
    $("out-send-row").hidden = !items.some((i) => i.state !== "done" || i.kind === "job");
    const to = S.roster.some((t) => t.id === picked) ? picked : out().sendTo;
    $("out-agent").innerHTML = S.roster.map((t) => `<option value="${t.id}"${t.id === to ? " selected" : ""}>${esc(t.name)}</option>`).join("");
  }

  function openList() {
    leftOut = null;
    picked = "";
    $("out-error").textContent = "";
    $("out-resume").hidden = false;
    renderList(out().items);
    if (!dialog.open) dialog.showModal();
  }

  $("out-btn").addEventListener("click", async () => {
    if (out().on) return openList();
    try {
      S.headingOut = await api("/api/heading-out", { channelId: S.view === "channel" ? S.current : undefined }); // it hears when all is closed
      render();
    } catch (err) {
      toast(err.message);
    }
  });
  $("out-open").addEventListener("click", openList);
  $("out-agent").addEventListener("change", (e) => (picked = e.target.value));
  $("out-list").addEventListener("click", (e) => {
    const b = e.target.closest("[data-out-open]");
    if (!b) return;
    dialog.close();
    openChannel(b.dataset.outOpen);
  });
  $("out-list").addEventListener("change", async (e) => {
    const id = e.target.dataset.outContinue;
    if (!id) return;
    $("out-error").textContent = "";
    try {
      S.headingOut = await api("/api/heading-out/continue", { id, on: e.target.checked });
    } catch (err) {
      $("out-error").textContent = err.message;
    }
    render();
  });
  dialog.addEventListener("close", () => (leftOut = null));

  /** Runs one of the two ways back, with both buttons off meanwhile. */
  async function back(run) {
    const btns = [$("out-resume"), $("out-send")];
    btns.forEach((b) => (b.disabled = true));
    $("out-error").textContent = "";
    try {
      await run();
    } catch (err) {
      $("out-error").textContent = err.message;
    } finally {
      btns.forEach((b) => (b.disabled = false));
    }
  }
  $("out-resume").addEventListener("click", () =>
    back(async () => {
      leftOut = []; // the update that turns it off comes before the answer: keep the list open until then
      const { skipped } = await api("/api/heading-out/resume", {}).catch((err) => {
        leftOut = null;
        throw err;
      });
      if (!skipped.length) {
        dialog.close();
        return toast("Back on.");
      }
      leftOut = skipped;
      $("out-title").textContent = "Back on, except for these";
      $("out-hint").textContent = "These couldn't be resumed:";
      $("out-list").innerHTML = skipped.map((s) => `<li dir="auto">${esc(s)}</li>`).join("");
      $("out-saving").hidden = $("out-resume").hidden = $("out-send-row").hidden = true; // Close stays
    }),
  );
  $("out-send").addEventListener("click", () =>
    back(async () => {
      const id = $("out-agent").value;
      const { channelId } = await api("/api/heading-out/send", { agentId: id });
      if (dialog.open) dialog.close();
      toast(`Back on. ${byId(id)?.name || id} has the list.`);
      if (S.channels.some((c) => c.id === channelId)) openChannel(channelId);
    }),
  );

  window.HeadingOut = { render, placeholder };
  if (S.headingOut) render(); // the page may have started before this file came
})();
