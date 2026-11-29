// The transcript of a job: what its Claude Code session said, ran and got back (GET /api/channels/:ch/jobs/:job/transcript).
// window.mountTranscript puts it in an element, in the channel's side panel or on its own page (transcript.html).
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ic = (name, cls = "") => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const el = (html) => {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstChild;
  };
  const dir = (s) => (/[֐-ࣿיִ-﷿ﹰ-﻿]/.test(s) ? "rtl" : "auto");
  const md = (text) => `<div class="md text" dir="${dir(text)}">${window.renderMarkdown(text, { people: {} })}</div>`;
  const STATUS = { running: ["Running", "run"], done: ["Done", "ok"], failed: ["Failed", "bad"], stopped: ["Stopped", "off"], blocked: ["Needs permission", "warn"], gone: ["Not kept", "off"] };

  const POLL_MS = 1500;
  const SLOW_MS = 5000; // after a few failed requests
  const MAX_NODES = 1500; // entries kept in the page; the oldest go, and "Load earlier" brings them back
  const NEAR = 40; // px from the bottom that still counts as following the job

  /**
   * One list of entries that follows a session file. `list` is the element that scrolls. Used for the job and, with
   * `sub`, for a subagent's steps inside its tool call.
   */
  function feed(list, o) {
    const base = `/api/channels/${encodeURIComponent(o.ch)}/jobs/${encodeURIComponent(o.job)}/transcript`;
    const sub = o.sub ? `&sub=${encodeURIComponent(o.sub)}` : "";
    const earlier = el(`<button type="button" class="btn ghost sm tx-earlier" hidden>Load earlier</button>`);
    const items = el(`<div class="tx-items"></div>`);
    const empty = el(`<p class="tx-empty" hidden></p>`);
    const lost = el(`<p class="tx-empty tx-lost" hidden>Lost the connection, retrying…</p>`);
    const pill = el(`<button type="button" class="btn secondary sm tx-new" hidden>${ic("down", "sm")}New activity</button>`);
    const latest = el(`<button type="button" class="btn secondary sm tx-latest" hidden>Back to the latest</button>`);
    list.append(earlier, latest, empty, items, lost, pill);

    let offset = 0;
    let loaded = false; // the first page came
    let status = "running";
    let agent = o.agent;
    let dead = false;
    let busy = false; // a request is out
    let errors = 0;
    let timer;
    let cut = false; // the newest chunks were dropped to keep the page small after Load earlier: it stopped following
    let info; // the last page's job
    let behind = false; // the last page ended before the end of the file: more to read now, whatever the status
    let stuck = true; // following the end
    let lastKind = "";
    let subs = {};
    const chunks = []; // oldest first: { from: file offset it begins at, nodes, ids }
    const pending = new Map(); // tool call id → { box, tail } until its result comes
    const orphans = new Map(); // tool call id → a result drawn before its call was (the call is in the earlier part)
    const nested = new Map(); // tool call id → the feed of its subagent

    const bottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < NEAR;
    const toBottom = () => {
      list.scrollTop = list.scrollHeight;
      stuck = true;
      pill.hidden = true;
    };
    list.addEventListener("scroll", () => {
      stuck = bottom();
      if (stuck) pill.hidden = true;
    });
    pill.onclick = toBottom;
    if (window.ResizeObserver) new ResizeObserver(() => stuck && !dead && (list.scrollTop = list.scrollHeight)).observe(list);

    // ----- Drawing -----
    function result(box, e) {
      const pre = el(`<pre class="tx-out${e.isError ? " err" : ""}">${esc(e.text || "(empty)")}</pre>`);
      box.append(pre);
      if (e.more) box.append(el(`<div class="tx-more">+${e.more.toLocaleString("en-US").replace(/,/g, " ")} more characters</div>`));
    }

    function toolNode(e, chunk) {
      const box = el(`<details class="tx-tool"><summary>${ic("right", "sm chev")}<span class="badge mono">${esc(e.name)}</span><span class="sum">${esc(e.summary)}</span><span class="pending" title="No result yet">⋯</span></summary></details>`);
      if (e.input && e.input !== "{}") box.append(el(`<pre class="tx-in">${esc(e.input)}</pre>`));
      const mate = orphans.get(e.id);
      const pend = box.querySelector(".pending");
      if (mate) {
        result(box, mate.entry);
        mate.node.remove();
        orphans.delete(e.id);
        pend.remove();
      } else pending.set(e.id, { box, pend });
      chunk.ids.push(e.id);
      return box;
    }

    function node(e, chunk) {
      if (e.k === "text") {
        const who = lastKind !== "text" && agent ? `<div class="who">${esc(agent.name)}</div>` : "";
        return el(`<div class="tx-text" style="--t:${esc(agent ? agent.color : "var(--muted-foreground)")}">${who}${md(e.text)}</div>`);
      }
      if (e.k === "prompt") {
        const first = chunk.from === 0 && chunk.prompts++ === 0; // the first prompt of the file is the brief
        const one = e.text.replace(/\s+/g, " ").slice(0, 110);
        const box = el(`<details class="tx-prompt"><summary>${ic("right", "sm chev")}<span class="badge">${first ? "Brief" : "Prompt"}</span><span class="sum">${esc(one)}</span></summary></details>`);
        box.append(el(md(e.text)));
        return box;
      }
      if (e.k === "tool") return toolNode(e, chunk);
      if (e.k === "result") {
        const p = pending.get(e.id);
        if (p) {
          p.pend.remove();
          result(p.box, e);
          pending.delete(e.id);
          const n = nested.get(e.id);
          if (n) n.finish();
          return null;
        }
        const box = el(`<details class="tx-tool"><summary>${ic("right", "sm chev")}<span class="badge mono">Result</span><span class="sum">${esc(e.text.replace(/\s+/g, " ").slice(0, 110))}</span></summary></details>`);
        result(box, e);
        orphans.set(e.id, { node: box, entry: e });
        return box;
      }
      if (e.k === "compact") return el(`<div class="tx-divider">Conversation compacted</div>`);
      return el(`<div class="tx-divider">${esc(e.text)}</div>`);
    }

    /** Subagent steps: a tool call whose subagent's file exists gets them, loaded when it is opened. */
    function attachSubs() {
      for (const [id, agentId] of Object.entries(subs)) {
        const p = pending.get(id);
        const box = p ? p.box : chunks.flatMap((c) => c.tools || []).find((t) => t.id === id)?.box;
        if (!box || box.dataset.sub) continue;
        box.dataset.sub = agentId;
        box.querySelector(".sum").after(el(`<span class="badge">steps</span>`));
        box.addEventListener("toggle", () => {
          if (!box.open || nested.has(id)) return;
          const inner = el(`<div class="tx-list tx-nested"></div>`);
          box.append(inner);
          const f = feed(inner, { ch: o.ch, job: o.job, sub: agentId, agent, nested: true });
          nested.set(id, f);
          if (!pending.has(id)) f.finish(); // its call already has its result: read what's there and stop
        });
      }
    }

    function add(entries, from, front) {
      const chunk = { from, nodes: [], ids: [], tools: [], prompts: 0 };
      const kind = lastKind;
      const frag = document.createDocumentFragment();
      for (const e of entries) {
        const n = node(e, chunk);
        if (!n) continue;
        if (e.k === "tool") chunk.tools.push({ id: e.id, box: n });
        chunk.nodes.push(n);
        frag.append(n);
        lastKind = e.k;
      }
      if (front) {
        lastKind = kind;
        const h = list.scrollHeight;
        items.prepend(frag);
        chunks.unshift(chunk);
        list.scrollTop += list.scrollHeight - h; // what you were reading stays where it was
      } else {
        items.append(frag);
        chunks.push(chunk);
      }
      return chunk;
    }

    /** Takes a chunk's lines off the page, and what was waiting on them. */
    function drop(c) {
      c.nodes.forEach((x) => x.remove());
      c.ids.forEach((id) => {
        pending.delete(id);
        nested.get(id)?.destroy();
        nested.delete(id);
      });
    }
    const count = () => chunks.reduce((s, c) => s + c.nodes.length, 0);

    // The cap: following the end drops the oldest chunks; after Load earlier it drops the newest instead (the reader is
    // up there), keeping the two nearest to where they are. A page can itself hold more than the cap.
    function trim() {
      let n = count();
      while (n > MAX_NODES && chunks.length > 1) {
        const c = chunks.shift();
        n -= c.nodes.length;
        drop(c);
      }
    }
    function trimEnd() {
      let n = count();
      while (n > MAX_NODES && chunks.length > 2) {
        const c = chunks.pop();
        n -= c.nodes.length;
        drop(c);
        cut = true;
      }
      latest.hidden = !cut;
    }

    /** Starts the list over, from the end of the file. */
    function restart() {
      chunks.splice(0).forEach(drop);
      items.replaceChildren();
      pending.clear();
      orphans.clear();
      loaded = false;
      offset = 0;
      lastKind = "";
      behind = false;
      cut = false;
      latest.hidden = true;
    }

    const settle = () => {
      // The job is over: a call with no result won't get one.
      if (status === "running" || behind) return;
      for (const p of pending.values()) {
        p.pend.textContent = "no result";
        p.pend.title = "The job ended before it came back";
      }
    };

    function show(page) {
      stuck = bottom(); // the scroll event can lag a frame behind a quick poll
      const wasStuck = stuck;
      const fresh = page.entries.length > 0;
      if (page.job && o.onInfo) o.onInfo(page);
      if (page.job) info = page;
      status = page.status;
      if (page.job && page.job.agent) agent = page.job.agent;
      subs = page.subs || {};
      if (cut) return; // the newest lines aren't on the page: "Back to the latest" starts over
      if (page.missing) {
        empty.hidden = false;
        empty.textContent = page.unreadable
          ? "Couldn't read the session file."
          : o.nested
            ? "No steps recorded."
            : status === "running"
              ? "No transcript yet. It appears with the job's first message."
              : "Claude Code didn't keep this session.";
        return;
      }
      if (page.reset && loaded) restart(); // the file is shorter than what was read: it was replaced
      if (!loaded) {
        loaded = true;
        add(page.entries, page.start, false);
      } else if (fresh) add(page.entries, page.start, false);
      behind = page.offset > offset && page.offset < page.size;
      offset = page.offset;
      empty.hidden = chunks.some((c) => c.nodes.length > 0);
      if (!empty.hidden) empty.textContent = o.nested ? "No steps recorded." : "Nothing in it yet.";
      attachSubs();
      settle();
      if (fresh && wasStuck) trim(); // never under a reader who has scrolled up
      earlier.hidden = !(chunks.length && chunks[0].from > 0);
      if (!fresh) return;
      if (wasStuck) toBottom();
      else pill.hidden = false;
    }

    // ----- Fetching -----
    async function get(query) {
      const res = await fetch(`${base}?${query}${sub}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { code: res.status });
      return data;
    }

    /** One request, drawn. */
    async function once() {
      busy = true;
      try {
        const page = await get(loaded ? `after=${offset}` : "");
        if (dead) return;
        if (errors) lost.hidden = true;
        errors = 0;
        show(page);
      } catch (err) {
        if (dead) return;
        if (err.code === 404) {
          empty.hidden = false;
          empty.textContent = "This job isn't kept any more.";
          status = "gone";
          behind = false;
          if (info && o.onInfo) o.onInfo({ ...info, status: "gone" });
        } else if (++errors >= 3) lost.hidden = false;
      } finally {
        busy = false;
      }
    }

    // One request at a time; the next waits for the last one's answer. A page holds at most 1 MB, so it goes on at once
    // while there is more in the file, and stops while the page is hidden.
    async function poll() {
      clearTimeout(timer);
      if (dead || busy || finished || cut) return;
      await once();
      if (dead || finished || status === "gone") return;
      // A job that isn't running can be set going again (Allow, Continue), so once caught up it is still looked at, slowly.
      if (document.visibilityState === "visible") timer = setTimeout(poll, behind && !errors ? 0 : errors >= 3 || status !== "running" ? SLOW_MS : POLL_MS);
    }
    let finished = false;
    const visible = () => document.visibilityState === "visible" && poll();
    document.addEventListener("visibilitychange", visible);

    earlier.onclick = async () => {
      earlier.disabled = true;
      try {
        const page = await get(`before=${chunks[0].from}`);
        add(page.entries, page.start, true);
        trimEnd();
        earlier.hidden = !(chunks[0].from > 0);
      } catch {}
      earlier.disabled = false;
    };
    pill.hidden = true;
    latest.onclick = () => {
      restart();
      toBottom();
      poll();
    };

    poll();
    return {
      /** Its tool call has its result, so it won't grow: read what's there once more and stop. */
      async finish() {
        finished = true;
        clearTimeout(timer);
        while (busy && !dead) await new Promise((r) => setTimeout(r, 50));
        while (!dead) {
          await once();
          if (!behind || errors) break; // all of it, or it can't be read
        }
      },
      destroy() {
        dead = true;
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", visible);
        nested.forEach((n) => n.destroy());
        list.replaceChildren();
      },
    };
  }

  /** Mounts the transcript of a job into `root`. o: { ch, job, popout (the page's own window), onClose, onPopout }. */
  window.mountTranscript = function (root, o) {
    const head = el(`<div class="tx-head"><span class="badge mono">${esc(o.job)}</span><span class="t">Transcript</span><span class="status"></span></div>`);
    if (o.onPopout) {
      const b = el(`<button type="button" class="btn ghost sm" title="Open in its own window">${ic("ext", "sm")}Pop out</button>`);
      b.onclick = o.onPopout;
      head.append(b);
    }
    if (o.onClose) {
      const b = el(`<button type="button" class="btn ghost icon sm" title="Close (Esc)" aria-label="Close the transcript">${ic("x", "sm")}</button>`);
      b.onclick = o.onClose;
      head.append(b);
    }
    const list = el(`<div class="tx-list" tabindex="0" aria-live="off"></div>`);
    const view = el(`<div class="tx-view"></div>`);
    view.append(head, list);
    root.replaceChildren(view);
    const f = feed(list, {
      ch: o.ch,
      job: o.job,
      onInfo(page) {
        const [label, cls] = STATUS[page.status] || [page.status, "off"];
        head.querySelector(".t").textContent = page.job.title || "Transcript";
        head.querySelector(".status").outerHTML = `<span class="badge tone tone-${cls} status">${page.status === "running" ? `<span class="dot pulse"></span>` : ""}${esc(label)}</span>`;
        if (o.onTitle) o.onTitle(page.job);
      },
    });
    return {
      destroy() {
        f.destroy();
        root.replaceChildren();
      },
    };
  };

  // The page of its own (transcript.html?ch=…&job=…).
  const page = document.querySelector("main.tx-page");
  if (page) {
    const q = new URLSearchParams(location.search);
    window.mountTranscript(page, {
      ch: q.get("ch") || "",
      job: q.get("job") || "",
      onTitle: (job) => (document.title = `${job.id} · ${job.title} · Harmonia`),
    });
  }
})();
