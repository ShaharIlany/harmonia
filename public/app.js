(() => {
  const $ = (id) => document.getElementById(id);
  const S = {
    user: "",
    roster: [],
    senders: [], // apps that post through /mcp (senders.ts): id, name, logo URL
    models: [],
    efforts: [],
    people: {}, // lowercased name → { name, color, me }
    channels: [],
    current: null,
    view: "channel", // "channel" | "standby" (no chat open) | a page: "setup", "slack", "usage" or an agent id
    msgs: {}, // channelId → Message[]
    activity: {}, // channelId → { agentId: status }
    unread: {},
    defaultCwd: "",
    channelName: "",
    cli: null,
    usage: null, // { fiveHour: { utilization, resetsAt }, sevenDay: {...}, at }
    sessions: [], // the six chat sessions: { agentId, sessionId, busyIn, activity, queue, turns, cost, context, cacheRead, inputTotal }
    chatModels: {},
    chatEfforts: [],
    compactChoices: [],
    compactDefaults: {},
    previews: {}, // channelId → its latest message (the chat list's second line)
    filter: "", // the chat list's search box
  };
  const byId = (id) => S.roster.find((t) => t.id === id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  /** An icon from the sprite in index.html (lucide paths). */
  const ic = (name, cls = "") => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  // Right-to-left when most letters are Hebrew/Arabic, even if the message opens with an @mention.
  const textDir = (s) => {
    const rtl = (s.match(/[֐-ࣿ]/g) || []).length;
    const ltr = (s.replace(/@[\p{L}\d_]+/gu, "").match(/[A-Za-z]/g) || []).length;
    return rtl > ltr ? "rtl" : "ltr";
  };
  // "Heading out" quotes reports in English lines, so there each line has its own direction (style.css).
  const msgDir = (m) => (m.meta?.outNote ? `data-by-line dir="ltr"` : `dir="${textDir(m.text)}"`);
  const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  // ---------- Attached files ----------
  const fileSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`);
  /** Pictures the page shows as they are; any other file is a card that opens in its app. */
  const INLINE_IMAGE = /^image\/(png|jpeg|gif|webp|bmp|avif)$/;
  const fileUrl = (chId, id) => `/api/channels/${chId}/files/${id}`;
  const MAX_FILE = 100 * 1024 * 1024; // as attachments.ts
  const MAX_FILES = 10;
  /** What kind of file it is, for its card: a label, and a badge with its extension in a colour for the kind. */
  function fileKind(name, type) {
    const ext = ((name.match(/\.([a-z0-9]{1,8})$/i) || [])[1] || "").toLowerCase();
    const is = (types, exts) => types.test(type) || exts.test(ext);
    const [label, color] =
      is(/pdf/, /^pdf$/) ? ["PDF", "#d93036"]
      : is(/word|opendocument\.text|rtf|pages/, /^(docx?|pages|rtf|odt)$/) ? ["Document", "#2563eb"]
      : is(/sheet|excel|csv|numbers/, /^(xlsx?|csv|tsv|numbers|ods)$/) ? ["Spreadsheet", "#15803d"]
      : is(/presentation|powerpoint|keynote/, /^(pptx?|key|odp)$/) ? ["Slides", "#c2410c"]
      : is(/zip|tar|gzip|7z|rar|compressed/, /^(zip|tar|gz|tgz|7z|rar)$/) ? ["Archive", "#4b5563"]
      : /^image\//.test(type) ? ["Image", "#7e22ce"]
      : /^video\//.test(type) ? ["Video", "#be185d"]
      : /^audio\//.test(type) ? ["Audio", "#be185d"]
      : /^text\/|json|xml|yaml|javascript|typescript/.test(type) ? ["Text", "#475569"]
      : ["File", "#475569"];
    return { label, color, ext: (ext || label).toUpperCase().slice(0, 4) };
  }
  const fileBadge = (name, type) => {
    const k = fileKind(name, type);
    return `<span class="f-ext" style="--fc:${k.color}" aria-hidden="true">${esc(k.ext)}</span>`;
  };
  /** A message's files in a line: "📷 Photo", "📷 3 photos", "📎 report.pdf", "📎 4 files". */
  const filesLabel = (files) =>
    !files || !files.length ? ""
    : files.every((f) => /^image\//.test(f.type)) ? (files.length > 1 ? `📷 ${files.length} photos` : "📷 Photo")
    : files.length > 1 ? `📎 ${files.length} files` : `📎 ${files[0].name}`;
  const fmtDay = (ts) => {
    const d = new Date(ts), today = new Date();
    const y = new Date(); y.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return "Today";
    if (d.toDateString() === y.toDateString()) return "Yesterday";
    return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  };
  const ago = (ts) => {
    const s = (Date.now() - ts) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(ts).toLocaleDateString([], { day: "numeric", month: "short" });
  };
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  // Before the app was renamed, these keys started with "team-chat:". Move them over once.
  try {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith("team-chat:")) continue;
      const renamed = "harmonia:" + k.slice("team-chat:".length);
      if (localStorage.getItem(renamed) === null) localStorage.setItem(renamed, localStorage.getItem(k));
      localStorage.removeItem(k);
    }
  } catch {}
  // Pinned and muted channels, and unread counts, are this Mac's choices: kept in the page's storage.
  const storedSet = (k) => {
    const set = new Set(JSON.parse(store.get(k) || "[]"));
    return { has: (id) => set.has(id), toggle: (id) => (set.has(id) ? set.delete(id) : set.add(id), store.set(k, JSON.stringify([...set]))) };
  };
  const pinned = storedSet("harmonia:pinned");
  const muted = storedSet("harmonia:muted");
  S.unread = JSON.parse(store.get("harmonia:unread") || "{}");
  const saveUnread = () => store.set("harmonia:unread", JSON.stringify(S.unread));
  // The chat list's time: 14:05 today, then Yesterday, the weekday, the date.
  const listTime = (ts) => {
    const d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString()) return fmtTime(ts);
    const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400e3);
    if (days === 1) return "Yesterday";
    if (days < 7) return d.toLocaleDateString([], { weekday: "long" });
    return d.toLocaleDateString([], { day: "numeric", month: "numeric", year: "2-digit" });
  };
  // A channel's avatar colour: one of the teammates' colours, picked by its name.
  const chColor = (c) => {
    const colors = S.roster.map((t) => t.color);
    let h = 0;
    for (const ch of c.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return colors.length ? colors[h % colors.length] : "#888";
  };

  /** The teammate a DM is with (a DM is a channel with `dm` set), or undefined for a channel. */
  const dmMate = (c) => (c && c.dm ? byId(c.dm) : undefined);
  /** A channel as you read it: "#name", or "Emily" for your DM with Emily. */
  const chLabel = (c) => (c.dm ? (dmMate(c) || { name: c.dm }).name : `#${c.name}`);
  const dmWith = (agentId) => S.channels.find((c) => c.dm === agentId);

  async function api(path, body) {
    const res = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }

  let toastTimer;
  function toast(text) {
    const t = $("toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3500);
  }

  // ---------- Sidebar ----------
  // Channel statuses, in sidebar order. Archived is folded away at the bottom.
  const STATUSES = [
    { id: "inProgress", label: "In progress" },
    { id: "waiting", label: "Waiting for response" },
    { id: "later", label: "For later" },
    { id: "", label: "Channels" },
    { id: "archived", label: "Archived" },
  ];
  const statusLabel = (id) => (STATUSES.find((x) => x.id === (id || "")) || {}).label || "";
  let showArchived = store.get("harmonia:archived-open") === "1";
  /** Who's thinking or writing here now. Not S.activity: it also lists a teammate still busy in another channel. */
  const writingIn = (c) => S.sessions.filter((x) => x.busyIn === c.id).map((x) => byId(x.agentId)).filter(Boolean);
  const runningJobs = (c) => (c.jobs || []).filter((j) => j.status === "running");
  /** The marks next to a row's name: dots while someone's writing there, a spinner (and how many) while jobs run there. */
  function activityMarks(c) {
    const writing = writingIn(c), jobs = runningJobs(c);
    // The list is drawn again on every job step: starting each animation at the clock's phase keeps it from jumping back.
    const mark = (cls, label, inner) => `<span class="act ${cls}" style="--at:-${Date.now() % 6000}ms" role="img" aria-label="${esc(label)}" title="${esc(label)}">${inner}</span>`;
    const names = (list) => list.map((t) => t.name).join(", ");
    return (
      (writing.length ? mark("act-writing", `${names(writing)} ${writing.length > 1 ? "are" : "is"} writing`, `<span class="dots"><i></i><i></i><i></i></span>`) : "") +
      (jobs.length
        ? mark("act-jobs", `${jobs.length} job${jobs.length > 1 ? "s" : ""} running: ${names([...new Set(jobs.map((j) => byId(j.agentId)).filter(Boolean))])}`, `${ic("loader", "xs spin")}${jobs.length > 1 ? jobs.length : ""}`)
        : "")
    );
  }
  /** The chat list's second line: who said what last, or who's typing right now. */
  function previewHtml(c) {
    const typing = writingIn(c);
    if (typing.length) return `<span class="c-typing">${c.dm ? "" : `${esc(typing.map((t) => t.name).join(", "))} ${typing.length > 1 ? "are" : "is"} `}typing…</span>`;
    const m = S.previews[c.id];
    if (!m || (m.author === "system" && !m.text)) return `<span class="c-folder">${esc(c.cwd.replace(/^\/Users\/[^/]+/, "~"))}</span>`;
    // In a DM it's clear who wrote, unless it was you.
    const who = m.author === "user" ? "You" : m.author === "system" || c.dm ? "" : authorName(m.author);
    const what = {
      permission: "needs your OK",
      tools: "asks for a tool",
      job: "started a job",
      error: snippet(m.text),
    }[m.kind] || [filesLabel(m.meta && m.meta.files), snippet(m.text)].filter(Boolean).join(" ");
    const lead = m.kind === "permission" || m.kind === "tools" ? ic("shield", "xs") + " " : "";
    return `${lead}${who ? `<span class="c-who">${esc(who)}:</span> ` : ""}<span dir="auto">${esc(what)}</span>`;
  }

  function renderSidebar() {
    const row = (c) => {
      // Archived channels are read-only: muted, an archive icon, and no unread count.
      const archived = c.status === "archived";
      const n = archived ? 0 : S.unread[c.id] || 0;
      const active = S.view === "channel" && c.id === S.current;
      const last = S.previews[c.id];
      // Channels you're working in show their last message under the name; the rest are one line. The activity marks
      // never change a row's height (rows below would jump).
      const tall = c.status === "inProgress" || c.status === "waiting";
      const task = c.task ? ` <span class="badge mono" title="ClickUp ${esc(c.task.id)}">${esc(c.task.id)}</span>` : "";
      const name = tall
        ? `<span class="two"><span class="nm"><span>${esc(c.name)}</span>${activityMarks(c)}${task}</span><span class="sub">${previewHtml(c)}</span></span>`
        : `<span class="lbl nm"><span>${esc(c.name)}</span>${activityMarks(c)}</span>${task}`;
      return `<li><button data-ch="${c.id}" class="row ${tall ? "tall" : ""} ${active ? "active" : ""} ${n ? "has-unread" : ""} ${c.status === "archived" ? "archived" : ""}" aria-haspopup="menu">
        ${ic(archived ? "archive" : "hash", "sm hash")}${name}<span class="meta">${last && !n ? listTime(last.ts) : ""}</span>
        ${muted.has(c.id) ? `<span class="flag" title="Muted">${ic("bell-off", "xs")}</span>` : ""}${pinned.has(c.id) ? `<span class="flag" title="Pinned">${ic("pin", "xs")}</span>` : ""}${n ? `<span class="unread ${muted.has(c.id) ? "muted" : ""}">${n}</span>` : ""}</button></li>`;
    };
    const byLatest = (a, b) => ((S.previews[b.id] || {}).ts || 0) - ((S.previews[a.id] || {}).ts || 0);
    const q = S.filter.trim().toLowerCase();
    // A channel matches by its name, its task, or one of its jobs' titles.
    const shown = S.channels.filter((c) => !c.dm && (!q || c.name.toLowerCase().includes(q) || (c.task && c.task.id.toLowerCase().includes(q)) || (q.length > 2 && (c.jobs || []).some((j) => j.title.toLowerCase().includes(q)))));
    // The search finds teammates too: their DMs, by name or role.
    const mates = S.roster.filter((t) => !q || t.name.toLowerCase().includes(q) || t.role.toLowerCase().includes(q));
    const pins = shown.filter((c) => pinned.has(c.id) && c.status !== "archived").sort(byLatest);
    $("channels").innerHTML =
      (pins.length ? `<li class="group-h ch-group">${ic("pin", "xs")}Pinned</li>` + pins.map(row).join("") : "") +
      STATUSES.map((st) => {
        const list = shown.filter((c) => (c.status || "") === st.id && !(pinned.has(c.id) && st.id !== "archived")).sort(byLatest);
        if (!list.length) return "";
        if (st.id === "archived") {
          list.sort((a, b) => (b.statusAt || 0) - (a.statusAt || 0));
          const open = showArchived || !!q;
          return `<li><button class="row archived-toggle" data-archived-toggle aria-expanded="${open}">${ic("archive", "sm")}<span class="lbl">Archived</span><span class="meta">${list.length}</span>${ic(open ? "down" : "right", "xs")}</button></li>` +
            (open ? list.map(row).join("") : "");
        }
        return `<li class="group-h ch-group">${st.id ? `<span class="dot status-dot s-${st.id}" aria-hidden="true"></span>` : ""}${st.label}</li>` + list.map(row).join("");
      }).join("") +
      (q && !shown.length && !mates.length ? `<li class="c-none">Nothing matches “${esc(S.filter)}”.</li>` : "");
    const inJob = new Set(S.channels.flatMap((c) => runningJobs(c).map((j) => j.agentId)));
    const busy = new Set([...inJob, ...S.sessions.filter((x) => x.busyIn).map((x) => x.agentId)]);
    // Each teammate is a DM: click to write to them alone. Their settings are in the row's menu and the DM's header.
    $("people").innerHTML = mates
      .map((t) => {
        const c = dmWith(t.id);
        const n = (c && S.unread[c.id]) || 0;
        const last = c && S.previews[c.id];
        const active = (S.view === "channel" && c && c.id === S.current) || S.view === t.id;
        // "in a job" is for a job somewhere else: what happens in the DM itself has its marks by the name.
        const away = inJob.has(t.id) && !(c && runningJobs(c).length);
        const meta = away ? "in a job" : last && !n ? listTime(last.ts) : "";
        return `<li><button class="row person ${active ? "active" : ""} ${n ? "has-unread" : ""}" style="--c:${t.color}" data-person="${t.id}" title="Message ${esc(t.name)} (${esc(t.role)})" aria-haspopup="menu">
          <span class="avatar xs">${t.avatar}<span class="presence ${busy.has(t.id) ? "busy" : ""}"></span></span><span class="lbl nm"><span>${esc(t.name)}</span>${c ? activityMarks(c) : ""}</span>
          <span class="meta ${away ? "busy" : ""}">${meta}</span>${c && muted.has(c.id) ? `<span class="flag" title="Muted">${ic("bell-off", "xs")}</span>` : ""}${n ? `<span class="unread ${c && muted.has(c.id) ? "muted" : ""}">${n}</span>` : ""}</button></li>`;
      })
      .join("");
  }
  $("search").addEventListener("input", (e) => {
    S.filter = e.target.value;
    renderSidebar();
  });
  $("search").addEventListener("keydown", (e) => {
    if (e.key === "Escape") (e.target.value = ""), (S.filter = ""), renderSidebar();
    if (e.key === "Enter") ($("channels").querySelector("[data-ch]") || $("people").querySelector("[data-person]"))?.click();
  });

  $("channels").addEventListener("click", (e) => {
    if (e.target.closest("[data-archived-toggle]")) {
      showArchived = !showArchived;
      store.set("harmonia:archived-open", showArchived ? "1" : "0");
      return renderSidebar();
    }
    const b = e.target.closest("[data-ch]");
    if (b) openChannel(b.dataset.ch);
  });
  $("people").addEventListener("click", (e) => {
    const b = e.target.closest("[data-person]");
    if (b) openDm(b.dataset.person);
  });

  /** Your DM with a teammate: made the first time you open it. */
  async function openDm(agentId) {
    let c = dmWith(agentId);
    if (!c) {
      try {
        c = await api(`/api/dms/${agentId}`, {});
      } catch (err) {
        return toast(err.message);
      }
      if (!S.channels.some((x) => x.id === c.id)) S.channels.push(c);
    }
    return openChannel(c.id);
  }
  for (const id of ["menu", "standby-menu"]) $(id).addEventListener("click", () => $("app").classList.toggle("nav-open"));

  // ---------- Claude CLI sign-in ----------
  function renderCli() {
    const c = S.cli;
    const out = !!c && !c.loggedIn;
    $("cli-banner").hidden = !out;
    $("cli-banner").innerHTML = out ? `<span><span class="dot bad" aria-hidden="true"></span>Claude Code is signed out</span><button type="button" class="btn outline sm" data-cli-login>Quick login</button>` : "";
    if (!c || out) return ($("cli").innerHTML = "");
    const until = c.expiresAt ? new Date(c.expiresAt).toLocaleDateString([], { day: "numeric", month: "short" }) : "";
    $("cli").innerHTML = `<span title="Claude CLI signed in${until ? ` until ${until}` : ""}">CLI signed in</span>
          <button type="button" class="cli-btn relogin" data-cli-login title="Sign in again">Re-login</button>`;
  }
  let loginPoll;
  async function refreshCli(fresh) {
    try {
      S.cli = await api(`/api/cli-auth${fresh ? "?fresh" : ""}`);
    } catch {
      S.cli = { loggedIn: false };
    }
    renderCli();
    return S.cli;
  }
  async function cliLogin() {
    try {
      await api("/api/cli-auth/login", {});
      toast("Finish signing in in the Terminal window and your browser.");
    } catch (err) {
      return toast(err.message);
    }
    const before = S.cli && S.cli.expiresAt;
    clearInterval(loginPoll);
    let tries = 0;
    loginPoll = setInterval(async () => {
      const c = await refreshCli(true);
      if ((c.loggedIn && c.expiresAt !== before) || ++tries > 60) clearInterval(loginPoll);
      if (c.loggedIn && c.expiresAt !== before) toast("Claude CLI is signed in."), document.dispatchEvent(new Event("harmonia:cli-signed-in"));
    }, 4000);
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-cli-login]")) cliLogin();
  });

  // ---------- Messages ----------
  const AUTH_ERROR = /authenticat|oauth|not logged in|log ?in|sign ?in|401/i;

  /** A permission or tool-request card (public/cards.js), with its buttons while it waits on you. */
  const cardHtml = (m, name) => window.approvalCard(m, name, currentChannel(), textDir);

  function msgHtml(m, prev) {
    if (m.author === "system") {
      // Several lines: what stopped while you were heading out (listMessage in heading-out.ts).
      if (m.text.includes("\n")) return `<div class="msg sys" data-id="${m.id}"><div class="md text" ${msgDir(m)}>${window.renderMarkdown(m.text, { people: S.people })}</div></div>`;
      // A pause after too many handoffs: Continue wakes the teammates it held back, like a reply would.
      const p = m.meta && m.meta.paused;
      const go = p ? (p.status === "pending" ? ` <button class="btn default sm" data-continue="${m.id}">Continue</button>` : ` <button class="btn" disabled>${p.status === "replied" ? "You replied" : "Continued"}</button>`) : "";
      return `<div class="msg sys" data-id="${m.id}"><span>${esc(m.text)}${go}</span></div>`;
    }
    const t = byId(m.author);
    // Written for you by an app through /mcp (a sender, made in Setup check): shown as that app, with its logo.
    const sender = m.author === "user" && m.meta && m.meta.sender ? m.meta.sender : null;
    const isUser = m.author === "user" && !sender;
    // Someone else in a linked Slack conversation (or, before it, a Teams chat): shown, read by the teammates, but never wakes them.
    const guest = m.author === "guest" ? (m.meta && m.meta.guest) || { name: "Someone" } : null;
    const guestWhere = m.meta && m.meta.via === "teams" ? "Teams" : "Slack";
    const name = sender ? sender.name : isUser ? S.user : t ? t.name : guest ? guest.name : m.author;
    // A run of messages from one person within a few minutes, on one day, reads as one group: one name, bubbles close together.
    const senderOf = (x) => (x.meta && x.meta.sender && x.meta.sender.id) || "";
    const cont = prev && prev.author === m.author && senderOf(prev) === senderOf(m) && m.ts - prev.ts < 5 * 60e3 && new Date(prev.ts).toDateString() === new Date(m.ts).toDateString();

    const hasFiles = !!(m.meta && m.meta.files && m.meta.files.length);
    let body;
    if (m.kind === "job") {
      body = jobCard(channelOf(m), m.meta.jobId);
    } else if (m.kind === "permission" || m.kind === "tools") {
      body = cardHtml(m, name);
    } else {
      body = `<div class="text" dir="${textDir(m.text)}">${window.renderMarkdown(m.text, { people: S.people })}</div>`;
      if (m.kind === "status") body = `<div class="text status-update" ${msgDir(m)}>${window.renderMarkdown(m.text, { people: S.people })}</div>`;
      if (m.kind === "error") {
        const fix = AUTH_ERROR.test(m.text) && !/thinking|signature/i.test(m.text) ? `<button class="btn default sm" data-cli-login>Quick login to Claude CLI</button>` : "";
        const again = t && !(m.meta && m.meta.retried) ? `<button class="btn outline sm" data-retry="${m.id}">${ic("refresh", "sm")}Try again</button>` : "";
        if (fix || again) body += `<div class="err-action">${fix}${again}</div>`;
      }
      if (hasFiles) body = filesHtml(m) + (m.text ? body : "");
    }

    if (m.meta && m.meta.replyTo) body = quoteHtml(m.meta.replyTo) + body;
    if (m.meta && m.meta.feedbackFor) body = `<div class="fb-tag">${ic("pen", "xs")}Feedback for ${esc(authorName(m.meta.feedbackFor))}</div>` + body;
    const tip = msgInfo(m);
    const wide = ["job", "permission", "tools"].includes(m.kind);
    const archived = currentChannel()?.status === "archived";
    const act = (attrs, label, icon) => `<button type="button" class="btn ghost icon sm" ${attrs} title="${label}" aria-label="${label}">${ic(icon, "sm")}</button>`;
    const actions = `<div class="hover-actions">${archived ? "" : act(`data-react-pick="${m.id}"`, "React", "smile") + act(`data-reply="${m.id}"`, `Reply${t ? ` (goes to ${esc(name)})` : ""}`, "reply") +
      (t ? act(`data-feedback="${m.id}"`, `Feedback for ${esc(name)}: ${esc(name)} updates its rules`, "pen") : "")}${act(`data-msg-menu="${m.id}"`, "More", "dots").replace('class="btn', 'class="m-more btn')}</div>`;
    const who = isUser || cont ? "" : guest || sender
      ? `<div class="who"><span class="nm">${esc(name)}</span><span class="role">${sender ? `app, for ${esc(S.user)}` : `in ${guestWhere}`}</span><time title="${esc(tip)}">${fmtTime(m.ts)}</time></div>`
      : `<div class="who"><button class="nm" data-person="${m.author}">${esc(name)}</button>${t ? `<span class="role">${esc(t.role)}</span>` : ""}<time title="${esc(tip)}">${fmtTime(m.ts)}</time></div>`;
    const logo = sender && (S.senders.find((x) => x.id === sender.id) || {}).logo;
    const av = isUser ? "" : cont ? `<span class="m-av"></span>` : sender
      ? `<span class="avatar m-av sender-av" title="${esc(name)}, an app posting for ${esc(S.user)}">${logo ? `<img src="${esc(logo)}" alt="">` : "🔌"}</span>`
      : guest
      ? `<span class="avatar m-av" title="${esc(name)}, in ${guestWhere}">👤</span>`
      : `<button class="avatar m-av" data-person="${m.author}" title="${esc(name)}'s settings">${t ? t.avatar : "🤖"}</button>`;
    return `<div class="msg ${isUser ? "out" : "in"} ${cont ? "cont" : "first"} ${m.kind === "error" ? "error" : ""}" data-id="${m.id}"${t ? ` style="--c:${t.color}"` : ""}>
      ${av}
      <div class="m-col">${who}
        <div class="bubble ${wide ? "wide" : ""} ${hasFiles ? "has-files" : ""} ${hasFiles && !m.text ? "only-files" : ""}"${cont ? ` title="${esc(fmtTime(m.ts))}"` : ""}>
          ${body}${actions}
        </div>
        ${m.meta && m.meta.reactions && m.meta.reactions.length ? reactionsHtml(m.id, m.meta.reactions) : ""}
        ${isUser ? `<div class="receipt" title="${esc(tip)}">${fmtTime(m.ts)}<span class="ticks" data-ticks="${m.id}"></span></div>` : ""}
        ${m.meta && m.meta.routedTo ? routedHtml(m.meta) : ""}
      </div>
    </div>`;
  }

  /** A message's files: pictures in a grid (click for the viewer), anything else as a card that opens in its app. */
  function filesHtml(m) {
    const pics = m.meta.files.filter((f) => INLINE_IMAGE.test(f.type));
    const docs = m.meta.files.filter((f) => !INLINE_IMAGE.test(f.type));
    const cols = pics.length === 1 ? 1 : pics.length <= 4 ? 2 : 3;
    const pic = (f) => `<button type="button" class="f-pic" data-file-view="${esc(f.id)}" data-mid="${m.id}" title="${esc(f.name)}"><img src="${fileUrl(S.current, f.id)}" alt="${esc(f.name)}" loading="lazy"></button>`;
    const doc = (f) => `<button type="button" class="f-doc" data-file-open="${esc(f.id)}" title="Open ${esc(f.name)}">${fileBadge(f.name, f.type)}
      <span class="f-info"><span class="f-name" dir="auto">${esc(f.name)}</span><span class="f-sub">${fileSize(f.size)} · ${esc(fileKind(f.name, f.type).label)}</span></span></button>`;
    return `<div class="files">${pics.length ? `<div class="f-pics" data-cols="${cols}">${pics.map(pic).join("")}</div>` : ""}${docs.map(doc).join("")}</div>`;
  }
  const fileAction = (chId, id, action) => api(`${fileUrl(chId, id)}/${action}`, {}).catch((err) => toast(err.message));

  /** The line under a message: who the channel's Mozart (or, when it couldn't answer, a rule) woke after it, and who just reacted. */
  function routedHtml(meta) {
    const names = (ids) => (ids || []).map((id) => byId(id)).filter(Boolean).map((x) => `${x.avatar} ${esc(x.name)}`).join(", ");
    const who = names(meta.routedTo);
    const reacted = names(meta.routeReact);
    const why = meta.routeWhy || "";
    const mozart = meta.routeBy === "mozart" || /^Mozart: /.test(why);
    const reason = esc(why.replace(/^Mozart: /, ""));
    const decided = `Mozart${who ? ` → ${who}` : ":"}${reacted ? `${who ? " ·" : ""} ${reacted} reacted instead` : ""}${reason ? ` · ${reason}` : ""}`;
    const text = mozart ? (who || reacted ? decided : `Mozart: nobody needs to answer${reason ? ` (${reason})` : ""}`) : `→ ${who || "nobody"}${reason ? ` · ${reason}` : ""}`;
    // The server says who decided (routeBy). Notes from before it said so only claim what their text shows.
    const tip = mozart
      ? "This channel's Mozart decided who answers, and whether a reaction is enough."
      : meta.routeBy === "rule"
        ? "Mozart didn't decide this one (it failed, timed out or isn't running), so a rule chose: the teammate waiting on your answer, else the one you were talking with, else the teammate who takes new topics."
        : "Who answers this message, and why.";
    return `<div class="routed" title="${tip}">${text}</div>`;
  }

  /** A language's name in English: "Hebrew" for "he-IL". */
  function langName(tag) {
    const code = String(tag || "").split(/[-_]/)[0];
    try {
      return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code;
    } catch {
      return code;
    }
  }

  /** Message details: when, what it cost. The bubble's time tooltip and the menu's last line. */
  function msgInfo(m) {
    const d = new Date(m.ts);
    return [
      `${d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })} ${fmtTime(m.ts)}`,
      m.meta && m.meta.tokens && `${m.meta.tokens.toLocaleString()} tokens`,
      m.meta && m.meta.cached !== undefined && `${Math.round(m.meta.cached * 100)}% cached`,
      m.meta && m.meta.via === "slack" && "from Slack",
      m.meta && m.meta.voice && `voice message in ${langName(m.meta.voice.language)}, transcribed`,
      m.meta && m.meta.via === "teams" && "from Microsoft Teams",
    ].filter(Boolean).join(" · ");
  }

  // ---------- Updates (over the air, from git; updates.ts) ----------
  const short = (sha) => (sha || "").slice(0, 7);
  function renderUpdate(u) {
    S.update = u;
    const el = $("update");
    const show = u && ["available", "building", "ready", "waiting", "installing", "failed"].includes(u.state);
    el.hidden = !show;
    if (!show) return;
    const n = (u.commits || []).length;
    const what = u.latestVersion ? `version ${u.latestVersion}` : n ? `${n} new commit${n === 1 ? "" : "s"}` : `version ${short(u.latest)}`;
    const running = u.version ? `Running version ${u.version}` : `Running ${short(u.current)}`;
    const [text, button] = {
      available: [`Update: ${what}`, u.auto ? "" : "Update"],
      building: [u.from === "release" ? `Getting ${what}… (${u.detail || "downloading"})` : `Building the update… (${what})`, ""],
      ready: [`Update ready: ${what}`, "Restart to update"],
      waiting: [`Update ready: restarts when nobody's working (${u.detail || "busy"})`, "Restart now"],
      installing: ["Restarting with the update…", ""],
      failed: ["Update failed", "Try again"],
    }[u.state];
    el.className = `update-status ${u.state}`;
    el.title = [u.state === "failed" ? u.detail : "", ...(u.commits || []), running].filter(Boolean).join("\n");
    el.innerHTML = `${ic(u.state === "failed" ? "x" : "up", "sm")}<span class="up-text">${esc(text)}</span>${button ? `<button class="cli-btn" data-update-apply>${esc(button)}</button>` : ""}`;
  }
  document.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-update-apply]")) return;
    try {
      renderUpdate(await api("/api/update/apply", {}));
    } catch (err) {
      toast(err.message);
    }
  });
  // The app's "Check for Updates…" menu item calls this.
  window.harmoniaCheckUpdates = async () => {
    try {
      const u = await api("/api/update/check", {});
      renderUpdate(u);
      if (u.state === "off") toast(u.detail || "Updates are off.");
      else if (u.checkError) toast(`Couldn't check for updates: ${u.checkError}`);
      else if (u.state === "idle") toast(u.detail ? `${u.detail} (running ${u.version ? `version ${u.version}` : short(u.current)})` : `Harmonia is up to date (${u.version ? `version ${u.version}` : short(u.current)}).`);
      else if (u.state === "failed") toast(`Update failed: ${u.detail}`);
    } catch (err) {
      toast(err.message);
    }
  };

  // ---------- Reactions and read ticks ----------
  function reactionsHtml(id, list) {
    const by = new Map();
    for (const r of list) by.set(r.emoji, [...(by.get(r.emoji) || []), r.by]);
    return `<div class="reactions">${[...by]
      .map(([emoji, who]) => {
        const mine = who.includes("user");
        const names = who.map((x) => (x === "user" ? "You" : authorName(x))).join(", ");
        return `<button class="reaction ${mine ? "mine" : ""}" ${mine ? `data-react="${esc(emoji)}" data-mid="${id}" title="${esc(names)} · click to take yours off"` : `title="${esc(names)}" tabindex="-1"`}>${esc(emoji)}${who.length > 1 ? `<b>${who.length}</b>` : ""}</button>`;
      })
      .join("")}</div>`;
  }
  const react = (id, emoji) => api(`/api/channels/${S.current}/react`, { messageId: id, emoji }).catch((err) => toast(err.message));
  /** ✓ sent, blue ✓✓ once a teammate has read it (its lastSeen in the channel is past the message). */
  function renderTicks() {
    const ch = currentChannel();
    const list = S.msgs[S.current] || [];
    if (!ch) return;
    const seen = Object.entries(ch.lastSeen || {});
    document.querySelectorAll("#messages [data-ticks]").forEach((el) => {
      const i = list.findIndex((m) => m.id === el.dataset.ticks);
      const readers = seen.filter(([, n]) => n > i).map(([id]) => authorName(id));
      el.className = `ticks ${readers.length ? "read" : ""}`;
      el.innerHTML = ic(readers.length ? "checks" : "check", "xs");
      el.title = readers.length ? `Read by ${readers.join(", ")}` : "Sent";
    });
  }

  // ---------- Replies ----------
  const authorName = (id) => (id === "user" ? S.user : id === "guest" ? "Someone in Slack" : byId(id)?.name || id);
  const snippet = (text) => {
    const s = window.Notifications.plain(text || "").replace(/\s+/g, " ").trim();
    return s.length > 140 ? s.slice(0, 139) + "…" : s;
  };
  function quoteHtml(r) {
    const t = byId(r.author);
    return `<button class="reply-quote" data-goto="${r.id}" style="--c:${t ? t.color : "var(--accent)"}" title="Show the original message">
      <span class="rq-name">${t ? t.avatar + " " : ""}${esc(authorName(r.author))}</span><span class="rq-text" dir="${textDir(r.text)}">${esc(snippet(r.text))}</span></button>`;
  }

  let replyTo = null; // { id, author, text } the composer is replying to
  function setReply(m) {
    replyTo = m ? { id: m.id, author: m.author, text: replyTextOf(m) } : null;
    renderReply();
    if (replyTo) input.focus();
  }
  function renderReply() {
    const bar = $("reply-bar");
    bar.hidden = !replyTo;
    if (!replyTo) return;
    const t = byId(replyTo.author);
    bar.innerHTML = `${ic("reply", "sm")}<span class="rb-main"><span class="rb-label">Replying to <b>${esc(authorName(replyTo.author))}</b>${t ? ` <span class="rb-hint">· only ${esc(t.name)} is woken</span>` : ""}</span>
      <span class="rb-text" dir="${textDir(replyTo.text)}">${esc(snippet(replyTo.text))}</span></span>
      <button type="button" class="btn ghost icon sm rb-x" data-reply-cancel aria-label="Cancel the reply" title="Cancel (Esc)">${ic("x", "sm")}</button>`;
  }
  const replyTextOf = (m) =>
    m.kind === "permission" ? `asks to use ${m.meta.permission.tool}` : m.kind === "tools" ? `asks for ${m.meta.toolRequest.tools.map((x) => x.name).join(", ")}` : m.text || filesLabel(m.meta && m.meta.files);

  function gotoMessage(id) {
    const far = drawOlderTo(id);
    const el = document.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
    if (!el) return toast("That message isn't loaded.");
    jump = { id, until: Date.now() + 1500 };
    stuck = false; // now, not at the scroll event: a picture that loads before it would take you back to the end
    el.scrollIntoView({ block: "center", behavior: far ? "instant" : "smooth" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  }

  // ---------- Job cards ----------
  const channelOf = () => currentChannel();
  const jobById = (ch, id) => ch && (ch.jobs || []).find((j) => j.id === id);
  // The server refuses it too: the Claude app would fork a running job's session and answer in it on its own.
  const OPEN_WHEN_DONE = "Opens in Claude once the job ends: the Claude app would fork a running job's session";
  const STATUS = {
    running: ["Running", "run"],
    done: ["Done", "ok"],
    failed: ["Failed", "bad"],
    stopped: ["Stopped", "off"],
    blocked: ["Needs permission", "warn"],
  };
  const dur = (ms) => {
    const s = Math.max(1, Math.round(ms / 1000));
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  };

  function jobCard(ch, jobId) {
    const j = jobById(ch, jobId);
    if (!j) return `<div class="card job" data-job="${esc(jobId)}"><div class="job-h"><span class="badge mono">${esc(jobId)}</span><span class="t">Job ${esc(jobId)}</span></div></div>`;
    const t = byId(j.agentId);
    const [label, cls] = STATUS[j.status] || [j.status, "off"];
    const run = j.status === "running";
    const took = j.endedAt ? dur(j.endedAt - j.startedAt) : dur(Date.now() - j.startedAt);
    // The footer says what the job's state is, not just that it ended: a job waiting for your OK hasn't finished.
    const ask = j.status === "blocked" && (S.msgs[ch.id] || []).find((m) => m.kind === "permission" && m.meta.permission.jobId === j.id && m.meta.permission.status === "pending");
    const ended = { done: "Done", failed: "Failed", stopped: "Stopped" }[j.status];
    const when = run
      ? `Started ${fmtTime(j.startedAt)}`
      : j.status === "blocked"
        ? `Waiting for your OK${j.endedAt ? ` since ${fmtTime(j.endedAt)}` : ""}${ask ? ` · <button type="button" class="cli-btn" data-goto="${ask.id}">Show the request</button>` : ""}`
        : j.endedAt ? `${ended || "Ended"} ${fmtTime(j.endedAt)}` : "";
    // The model it runs on: the teammate's pick or its default ("small" jobs from before the pick ran on Sonnet).
    const model = j.size === "small" ? "sonnet" : j.model;
    return `<div class="card job job-${cls}" data-job="${j.id}" style="--c:${t ? t.color : "var(--muted-foreground)"}">
      <div class="job-h"><span class="badge mono">${esc(j.id)}</span><span class="t">${esc(j.title)}</span>
        ${model ? `<span class="badge" title="The model this job runs on">${esc(model[0].toUpperCase() + model.slice(1))}</span>` : ""}
        ${j.permissionMode && j.permissionMode !== S.defaultPermissionMode && PERMISSION_MODES[j.permissionMode] ? `<span class="badge job-pm" title="${esc(PERMISSION_MODES[j.permissionMode][1])} Not the default for new channels.">${esc(PERMISSION_MODES[j.permissionMode][0])}</span>` : ""}
        <span class="badge tone tone-${cls}">${run ? `<span class="dot pulse"></span>` : ""}${label}</span></div>
      ${run ? `<div class="indet"></div>` : ""}
      <div class="job-b">${run
        ? `<div class="job-act">${ic("loader", "sm spin")}<span>${esc(j.activity || "starting")}</span><span class="el">${took}</span></div>`
        : `<div class="facts"><span class="badge">${ic("clock", "xs")}${took}</span></div>`}
        ${(j.messages || []).map((m) => `<details class="report job-msg" data-msg="${esc(m.id)}"><summary>${ic("right", "sm")}Sent ${fmtTime(m.at)}${m.read ? "" : run ? " (not read yet)" : " (not read)"}<span class="sum">${esc(m.text.replace(/\s+/g, " ").slice(0, 110))}</span></summary><div class="md text" dir="${textDir(m.text)}">${window.renderMarkdown(m.text, { people: S.people })}${m.approved ? `<p>Approved with it: ${esc(m.approved.join(", ").replace(/_/g, " "))}</p>` : ""}</div></details>`).join("")}
        ${j.report && !run ? `<details class="report"><summary>${ic("right", "sm")}Report</summary><div class="md text" dir="${textDir(j.report)}">${window.renderMarkdown(j.report, { people: S.people })}</div></details>` : ""}
      </div>
      <div class="job-f"><span class="grow">${when}</span>
        <button class="btn outline sm" data-transcript="${j.id}" data-ch="${ch.id}" title="What this job said and ran, live">${ic("panel", "sm")}Transcript</button>
        <button class="btn outline sm" data-open-job="${j.id}" data-ch="${ch.id}" ${run ? `disabled title="${OPEN_WHEN_DONE}"` : ""}>${ic("ext", "sm")}Open in Claude</button>
        ${run ? `<button class="btn outline sm" data-stop-job="${j.id}">${ic("stop", "sm")}Stop</button>` : ""}
      </div>
    </div>`;
  }

  function refreshJobCards(chId, jobId) {
    if (chId !== S.current || S.view !== "channel") return;
    // A running job's card is drawn again every few seconds. The thread stays where it was: at the end if you were there
    // (the card can come back a different height), else at the same place.
    const thread = $("messages");
    const atEnd = stuck || nearBottom();
    const top = thread.scrollTop;
    document.querySelectorAll(`.job[data-job="${jobId}"]`).forEach((el) => {
      // The report and each message stay open if they were, folded or in full; a message is known by its id.
      const open = new Map([...el.querySelectorAll("details[open]")].map((d) => [d.dataset.msg || "", !!d.querySelector(".text.clamped")]));
      el.outerHTML = jobCard(currentChannel(), jobId);
      document.querySelectorAll(`.job[data-job="${jobId}"] details`).forEach((d) => {
        const folded = open.get(d.dataset.msg || "");
        if (folded === undefined) return;
        d.setAttribute("open", "");
        if (folded) clampLong(d);
        else d.querySelector(".text").dataset.checked = "1"; // not folded again when it's next measured
      });
    });
    if (atEnd) toBottom();
    else (thread.scrollTop = top), aim();
  }

  function dayDivider(m, prev) {
    return !prev || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString() ? `<div class="day"><span>${fmtDay(m.ts)}</span></div>` : "";
  }

  /**
   * Folds long messages behind "Show more". Measured again when the window changes size (`all`). Everything is measured
   * first and changed after: a change between two measurements makes the browser lay the whole thread out again each time.
   */
  function clampLong(root, all = false) {
    const button = (el) => (el.nextElementSibling?.classList.contains("more") ? el.nextElementSibling : null);
    const els = [...root.querySelectorAll(all ? ".text[data-checked]" : ".text:not([data-checked])")].filter(
      // One you opened stays open. A closed report is measured when it opens: until then nobody sees it, and laying out each one is slow.
      (el) => button(el)?.textContent !== "Show less" && !el.closest("details:not([open])"),
    );
    els.forEach((el) => el.classList.remove("clamped"));
    const long = els.map((el) => el.scrollHeight > 420);
    els.forEach((el, i) => {
      el.dataset.checked = "1";
      let b = button(el);
      if (!long[i]) return b && b.remove();
      el.classList.add("clamped");
      if (b) return;
      b = document.createElement("button");
      b.className = "more";
      b.textContent = "Show more";
      b.onclick = () => {
        const open = el.classList.toggle("clamped");
        b.textContent = open ? "Show more" : "Show less";
        markPlace(); // the rest of the text opens under what you see, also with only the button left in the view
      };
      el.after(b);
    });
  }
  $("messages").addEventListener("toggle", (e) => e.target.open && clampLong(e.target), true);
  let reclampTimer;
  window.addEventListener("resize", () => {
    clearTimeout(reclampTimer);
    reclampTimer = setTimeout(() => clampLong($("messages"), true), 200);
  });

  const nearBottom = (px = 120) => {
    const el = $("messages");
    return !jumping() && el.scrollHeight - el.scrollTop - el.clientHeight < px;
  };
  let stuck = true; // the view is right at the bottom, not just near it: a picture that loads keeps it there
  const toBottom = () => {
    stuck = true;
    jump = null;
    $("messages").scrollTop = $("messages").scrollHeight;
    markPlace();
  };
  $("messages").addEventListener(
    "scroll",
    () => {
      keepPlace();
      stuck = nearBottom(4);
      fillTop();
      clearTimeout(trimTimer);
      if (nearBottom()) trimTimer = setTimeout(trimTop, 300); // once the scrolling has settled
    },
    { passive: true },
  );
  $("messages").addEventListener("load", (e) => e.target.tagName === "IMG" && stuck && toBottom(), true);

  // What you're reading stays where it is when something above it changes size: a picture that loads late, a job card, older
  // messages coming or going. WebKit doesn't do that by itself, so it's done here for every browser (overflow-anchor is off).
  let place = null; // what's at the top of the view, how far down the thread it and its message are, and the scroll position
  const depth = (x) => x.getBoundingClientRect().top - $("messages").getBoundingClientRect().top + $("messages").scrollTop;
  /** The first thing inside `el` that starts in the view, or a text that began above it. A picture cut by the edge isn't it:
      when it loads, what's under it has to stay. */
  function firstInView(el, top) {
    for (const x of el.children) {
      if (x.matches(".m-av, .hover-actions, svg")) continue; // beside the text, not above it (and a spinner's box turns)
      const r = x.getBoundingClientRect();
      if (!r.height || r.bottom <= top) continue;
      if (r.top >= top || x.matches(".text, summary")) return x;
      const inner = firstInView(x, top);
      if (inner) return inner;
    }
  }
  function markPlace() {
    const el = $("messages"), all = el.children;
    if (!el.clientHeight) return;
    const top = el.getBoundingClientRect().top;
    let a = 0, b = all.length - 1;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (all[mid].getBoundingClientRect().bottom > top) b = mid;
      else a = mid + 1;
    }
    const cut = all[a];
    if (!cut) return void (place = null);
    const at = cut.getBoundingClientRect().top >= top ? cut : firstInView(cut, top) || all[a + 1] || cut;
    const m = at.closest(".msg") || at;
    place = { at, depth: depth(at), id: m.dataset.id, from: depth(m), top: el.scrollTop };
  }
  /** How far what's at the top of the view has moved. A message or card that changed was drawn again: the same part of it counts. */
  function movedBy() {
    const { at, id } = place;
    if (at.isConnected && !at.closest("details:not([open]) > :not(summary)")) return depth(at) - place.depth;
    const m = id && $("messages").querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
    if (!m) return 0;
    let old = at;
    while (old.parentElement && old !== m) old = old.parentElement;
    // In a job card the messages sent to the job come before its report, and there can be more of them now.
    const kind = (x) => `${x.tagName} ${x.classList[0]} ${x.closest("[data-msg]")?.dataset.msg}`;
    const alike = (root) => [root, ...root.querySelectorAll(at.tagName)].filter((x) => kind(x) === kind(at));
    const now = old !== m && alike(m)[alike(old).indexOf(at)];
    return now ? depth(now) - place.depth : depth(m) - place.from;
  }
  function keepPlace() {
    const el = $("messages");
    if (!el.clientHeight) return;
    const moved = place ? movedBy() : 0;
    // A thread that got shorter may have pulled the view up already: then it counts from where the view was.
    if (moved) el.scrollTop = Math.round(moved + (place.top > el.scrollHeight - el.clientHeight ? place.top : el.scrollTop));
    markPlace();
    if (moved) aim(); // setting the position stops a smooth scroll
  }
  // A jump to a message passes pictures that load on the way: when one does, it goes straight there. It ends when you scroll yourself.
  let jump = null;
  const jumping = () => !!jump && Date.now() < jump.until;
  function aim() {
    if (jumping()) document.querySelector(`.msg[data-id="${CSS.escape(jump.id)}"]`)?.scrollIntoView({ block: "center", behavior: "instant" });
  }
  for (const type of ["wheel", "pointerdown", "keydown"]) document.addEventListener(type, () => (jump = null), { capture: true, passive: true });
  const sizes = new ResizeObserver(() => (keepPlace(), aim())); // runs before the change is painted
  new MutationObserver((changes) => {
    for (const c of changes) {
      c.removedNodes.forEach((x) => x.nodeType === 1 && sizes.unobserve(x));
      c.addedNodes.forEach((x) => x.nodeType === 1 && sizes.observe(x));
    }
  }).observe($("messages"), { childList: true });

  // A teammate's reply is posted after the cards its turn made (start_job runs before the turn's text is in), so
  // "On it, I started a job." would read under its own job card. On screen, a turn's words come first and its cards
  // under them. Only the order shown changes, not what's stored.
  const CARDS = new Set(["job", "permission", "tools"]);
  const sameTurn = (card, m) => CARDS.has(card.kind) && card.author === m.author && (card.meta?.answers ? card.meta.answers === m.meta.answers : m.ts - card.ts < 60_000);
  function displayOrder(list) {
    const out = list.slice();
    for (let i = 1; i < out.length; i++) {
      const m = out[i];
      if ((m.kind && m.kind !== "text") || !m.meta?.answers || !byId(m.author)) continue;
      let j = i;
      while (j > 0 && sameTurn(out[j - 1], m)) j--;
      if (j < i) out.splice(j, 0, ...out.splice(i, 1));
    }
    return out;
  }

  // Only the end of a chat is drawn: a page with thousands of messages makes every change slow, in the Mac app's WebKit
  // most of all. Older ones are added above as you scroll up to them or jump to one, and go again once you're back at the end.
  const DRAWN = 100; // messages drawn when a chat opens
  const MORE = 50; // added at a time
  let older = 0; // how many messages of the open chat come before the first one drawn
  let drawnAll = false; // the browser's find is searching the thread: keep all of it
  let trimTimer;

  const drawn = (list, from, to) => list.slice(from, to).map((m, i) => dayDivider(m, list[from + i - 1]) + msgHtml(m, list[from + i - 1])).join("");

  /** Draws the messages from `from` on, above the ones already there. What you're looking at stays where it is. */
  function drawOlder(from) {
    if (from >= older) return;
    const el = $("messages");
    el.insertAdjacentHTML("afterbegin", drawn(displayOrder(S.msgs[S.current]), from, older));
    older = from;
    clampLong(el);
    renderTicks();
    keepPlace();
  }
  /** Keeps a screen or more of messages above the view while there are any. */
  function fillTop() {
    const el = $("messages");
    while (older && el.clientHeight && el.scrollTop < 1000) drawOlder(Math.max(0, older - MORE));
  }
  /** Draws up to a message and some above it. False when that's all drawn already. */
  function drawOlderTo(id) {
    const i = displayOrder(S.msgs[S.current] || []).findIndex((m) => m.id === id);
    const from = Math.max(0, i - MORE);
    if (i < 0 || from >= older) return false;
    drawOlder(from);
    return true;
  }
  /** At the end of the chat again: takes the older messages off, up to one you opened something in, selected or focused. */
  function trimTop() {
    const el = $("messages");
    const sel = getSelection();
    const extra = [...el.querySelectorAll(":scope > .msg")].slice(0, -DRAWN);
    if (extra.length < MORE || drawnAll || !(stuck || nearBottom()) || !el.clientHeight || (!sel.isCollapsed && el.contains(sel.anchorNode))) return;
    for (const m of extra) {
      if (m.contains(document.activeElement) || m.querySelector("details[open], .text:not(.clamped) + .more")) break;
      while (el.firstElementChild !== m) el.firstElementChild.remove(); // its day line
      m.remove();
      older++;
    }
    keepPlace();
  }
  // The browser's find only sees what's drawn, so ⌘F (Ctrl+F) draws the whole chat before the find bar opens. The Mac app has no find.
  document.addEventListener("keydown", (e) => {
    // The letter on the key; on a layout without Latin letters (Hebrew), where the F key is.
    const f = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === "f" : e.code === "KeyF";
    if (!f || e.metaKey === e.ctrlKey || e.altKey || e.shiftKey || S.view !== "channel" || window.webkit?.messageHandlers?.notify) return;
    drawnAll = true;
    drawOlder(0);
  });
  // Home and End (⌘↑ and ⌘↓ on a Mac) go to the real start and end of the chat, not of what's drawn.
  document.addEventListener("keydown", (e) => {
    const arrows = e.metaKey && !e.ctrlKey;
    const home = e.key === "Home" || (arrows && e.key === "ArrowUp"), end = e.key === "End" || (arrows && e.key === "ArrowDown");
    if (!(home || end) || e.altKey || e.shiftKey || e.defaultPrevented || S.view !== "channel" || !S.current || e.target.matches("input, textarea, select")) return;
    // With nothing focused, the keys belong to what you last clicked.
    const at = e.target === document.body ? getSelection().anchorNode || e.target : e.target;
    if (at !== document.body && !$("messages").parentElement.contains(at)) return; // a side panel
    e.preventDefault();
    if (end) return toBottom();
    drawOlder(0);
    stuck = false;
    $("messages").scrollTop = 0;
  });

  function renderMessages() {
    const list = displayOrder(S.msgs[S.current] || []);
    const el = $("messages");
    older = Math.max(0, list.length - DRAWN);
    drawnAll = false;
    place = null;
    if (!list.length) {
      const t = dmMate(currentChannel());
      el.innerHTML = t
        ? `<div class="empty"><div class="big">${t.avatar}</div>
        <div>This is the start of your DM with <b>${esc(t.name)}</b>. Only ${esc(t.name)} reads it, and only ${esc(t.name)} answers.</div></div>`
        : `<div class="empty"><div class="big">${S.roster.map((t) => t.avatar).join("")}</div>
        <div>This is the start of <b>#${esc(currentChannel().name)}</b>. Say hi, or @mention someone to give them a job.</div></div>`;
      return;
    }
    el.innerHTML = drawn(list, older);
    renderStack();
    clampLong(el);
    renderTicks();
    toBottom();
    fillTop();
  }

  /** The header's avatar stack: the teammates who've posted here (in a DM, just the mate). */
  function renderStack() {
    const c = currentChannel();
    const mate = dmMate(c);
    const ids = mate ? [] : [...new Set((S.msgs[S.current] || []).map((m) => m.author))];
    const who = S.roster.filter((t) => ids.includes(t.id)).slice(0, 5);
    $("ch-stack").innerHTML = who.map((t) => `<span class="avatar sm" style="--c:${t.color}" title="${esc(t.name)}">${t.avatar}</span>`).join("");
  }

  function appendMessage(m) {
    const list = S.msgs[S.current];
    const prev = list[list.length - 2];
    const stick = nearBottom() || m.author === "user";
    if (list.length === 1) return renderMessages();
    // A turn's text goes above its cards (displayOrder). The first card is drawn again under it: it no longer starts the group.
    const order = displayOrder(list);
    const i = order.lastIndexOf(m);
    const card = i < order.length - 1 && $("messages").querySelector(`.msg[data-id="${CSS.escape(order[i + 1].id)}"]`);
    if (card) {
      if (card.previousElementSibling?.matches(".day")) card.previousElementSibling.remove();
      card.insertAdjacentHTML("beforebegin", drawn(order, i, i + 2));
      card.remove();
    } else $("messages").insertAdjacentHTML("beforeend", dayDivider(m, prev) + msgHtml(m, prev));
    renderStack();
    clampLong($("messages"));
    renderTicks();
    if (stick) (toBottom(), trimTop());
  }

  // ---------- Context menus (right-click, or the ⌄ / ⋮ buttons) ----------
  // items: { label, icon, run, danger, checked, disabled } | { sep: true } | { head: "…" } | { emojis: [...], run(emoji) } | { info: "…" }
  const menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.setAttribute("role", "menu");
  menuEl.hidden = true;
  document.body.append(menuEl);
  let menuItems = [], menuReturn = null;

  function openMenu(items, at, from) {
    menuItems = items.filter(Boolean);
    menuReturn = from || document.activeElement;
    menuEl.innerHTML = menuItems
      .map((it, i) => {
        if (it.sep) return `<div class="menu-sep" role="separator"></div>`;
        if (it.head) return `<div class="menu-head">${esc(it.head)}</div>`;
        if (it.info) return `<div class="menu-info">${esc(it.info)}</div>`;
        if (it.emojis) return `<div class="menu-emojis">${it.emojis.map((e) => `<button role="menuitem" data-i="${i}" data-emoji="${esc(e)}" class="${it.current === e ? "sel" : ""}" aria-label="React ${esc(e)}">${esc(e)}</button>`).join("")}</div>`;
        return `<button role="menuitem${it.checked !== undefined ? "checkbox" : ""}" data-i="${i}" class="menu-item ${it.danger ? "danger" : ""}" ${it.disabled ? "disabled" : ""} ${it.checked !== undefined ? `aria-checked="${it.checked}"` : ""}>
          <span class="mi-icon" aria-hidden="true">${it.checked ? ic("check", "sm") : it.icon ? ic(it.icon, "sm") : ""}</span><span>${esc(it.label)}</span></button>`;
      })
      .join("");
    menuEl.hidden = false;
    // At the pointer, or under the button; kept inside the window.
    const r = menuEl.getBoundingClientRect();
    const x = Math.min(at.x, innerWidth - r.width - 8), y = at.y + r.height > innerHeight - 8 ? Math.max(8, at.y - r.height) : at.y;
    menuEl.style.left = `${Math.max(8, x)}px`;
    menuEl.style.top = `${y}px`;
    menuEl.querySelector("button:not([disabled])")?.focus();
  }
  function closeMenu(refocus = true) {
    if (menuEl.hidden) return;
    menuEl.hidden = true;
    if (refocus && menuReturn && document.contains(menuReturn)) menuReturn.focus();
  }
  menuEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b || b.disabled) return;
    const it = menuItems[b.dataset.i];
    closeMenu(false);
    it.run(b.dataset.emoji);
  });
  menuEl.addEventListener("keydown", (e) => {
    const btns = [...menuEl.querySelectorAll("button:not([disabled])")];
    const i = btns.indexOf(document.activeElement);
    // Up and down move through the menu; left and right also work along the emoji row.
    const sideways = e.key === "ArrowLeft" || e.key === "ArrowRight";
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step && (!sideways || document.activeElement.dataset.emoji)) {
      e.preventDefault();
      btns[(i + step + btns.length) % btns.length]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      closeMenu();
    }
  });
  document.addEventListener("mousedown", (e) => !menuEl.contains(e.target) && closeMenu(false), true);
  window.addEventListener("blur", () => closeMenu(false));
  window.addEventListener("resize", () => closeMenu(false));
  document.addEventListener("scroll", () => closeMenu(false), true);
  const atButton = (b) => {
    const r = b.getBoundingClientRect();
    return { x: r.left, y: r.bottom + 4 };
  };
  const copy = (text, what) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied.`), () => toast("Couldn't copy."));
  const QUICK = ["👍", "❤️", "😂", "😮", "🙏", "✅"];

  function messageMenu(m) {
    const t = byId(m.author);
    const ch = currentChannel();
    const archived = ch.status === "archived";
    const mine = (m.meta?.reactions || []).find((r) => r.by === "user");
    const job = m.kind === "job" && jobById(ch, m.meta.jobId);
    const files = (m.meta && m.meta.files) || [];
    return [
      !archived && m.author !== "system" && { emojis: QUICK, current: mine && mine.emoji, run: (e) => react(m.id, e) },
      !archived && { label: t ? `Reply to ${t.name}` : "Reply", icon: "reply", run: () => setReply(m) },
      t && !archived && { label: `Feedback for ${t.name}…`, icon: "pen", run: () => window.Feedback.open(m) },
      m.text && { label: "Copy text", icon: "copy", run: () => copy(m.text, "Text") },
      files.length && { sep: true },
      files.length === 1 && { label: `Open ${files[0].name}`, icon: "ext", run: () => fileAction(ch.id, files[0].id, "open") },
      ...files.map((f) => ({ label: files.length === 1 ? "Show in Finder" : `Show ${f.name} in Finder`, icon: "folder", run: () => fileAction(ch.id, f.id, "reveal") })),
      files.length && { sep: true },
      m.meta?.replyTo && { label: "Show the quoted message", icon: "up", run: () => gotoMessage(m.meta.replyTo.id) },
      m.kind === "error" && t && !m.meta?.retried && !archived && { label: "Try again", icon: "refresh", run: () => api(`/api/channels/${S.current}/retry`, { messageId: m.id }).catch((err) => toast(err.message)) },
      job && { sep: true },
      job && { label: `Transcript of ${job.id}`, icon: "panel", run: () => openTranscript(ch.id, job.id) },
      job && { label: `Open ${job.id} in Claude`, icon: "ext", disabled: job.status === "running", run: () => openJobSession(ch.id, job.id) },
      job && job.status === "running" && { label: `Stop ${job.id}`, icon: "stop", danger: true, run: () => api(`/api/channels/${S.current}/stop-job`, { jobId: job.id }).then((r) => toast(r.message), (err) => toast(err.message)) },
      t && { sep: true },
      t && !archived && { label: `Message @${t.name}`, icon: "at", run: () => mentionInComposer(t) },
      t && { label: `${t.name}'s settings`, icon: "sliders", run: () => openAgent(t.id) },
      { sep: true },
      { info: msgInfo(m) },
    ];
  }

  function channelMenu(c) {
    const t = dmMate(c);
    if (c.dm) return [
      t && { label: `${t.name}'s settings and memory`, icon: "sliders", run: () => openAgent(t.id) },
      { label: muted.has(c.id) ? "Unmute notifications" : "Mute notifications", icon: muted.has(c.id) ? "🔔" : "🔕", run: () => (muted.toggle(c.id), renderSidebar(), updateTitle()) },
      { sep: true },
      { label: "Open the folder in Finder", icon: "folder", run: () => api(`/api/channels/${c.id}/open-folder`, {}).catch((err) => toast(err.message)) },
      { label: "Copy the folder path", icon: "copy", run: () => copy(c.cwd, "Path") },
    ];
    const st = (id, label) => ({ label, checked: (c.status || "") === id, run: () => setStatus(c, id) });
    // The mark is on the channel's own choice, or on the machine's default when it has none.
    const pm = (id, label) => ({ label, checked: (c.permissionMode || S.defaultPermissionMode) === id, run: () => setPermissionMode(c, id) });
    const n = S.unread[c.id] || 0;
    return [
      { label: "Open", icon: "msg", run: () => openChannel(c.id) },
      n ? { label: "Mark as read", icon: "check", run: () => ((S.unread[c.id] = 0), unreadChanged()) } : { label: "Mark as unread", icon: "circle", run: () => ((S.unread[c.id] = 1), unreadChanged()) },
      { label: pinned.has(c.id) ? "Unpin" : "Pin to the top", icon: "pin", run: () => (pinned.toggle(c.id), renderSidebar()) },
      { label: muted.has(c.id) ? "Unmute notifications" : "Mute notifications", icon: muted.has(c.id) ? "🔔" : "🔕", run: () => (muted.toggle(c.id), renderSidebar(), updateTitle()) },
      { sep: true },
      { head: "Status" },
      st("inProgress", "In progress"),
      st("waiting", "Waiting for response"),
      st("later", "For later"),
      st("", "No status"),
      { sep: true },
      { head: "Permissions" },
      pm("bypass", "Run everything without asking"),
      pm("acceptEdits", "Edit files freely, ask before commands"),
      pm("ask", "Ask before edits and commands"),
      { sep: true },
      c.task && { label: `Open ${c.task.id} in Chrome`, icon: "ext", run: () => openTask(c) },
      { label: c.task ? "Change the ClickUp task…" : "Add a ClickUp task…", icon: "tag", run: () => editTask(c) },
      { label: "Open the folder in Finder", icon: "folder", run: () => api(`/api/channels/${c.id}/open-folder`, {}).catch((err) => toast(err.message)) },
      { label: "Copy the folder path", icon: "copy", run: () => copy(c.cwd, "Path") },
      { sep: true },
      c.status === "archived" ? { label: "Unarchive", icon: "archive", run: () => setStatus(c, "") } : { label: "Archive", icon: "archive", run: () => setStatus(c, "archived") },
    ];
  }

  function personMenu(t) {
    const sid = S.sessions.find((x) => x.agentId === t.id)?.sessionId;
    const ch = currentChannel();
    const dm = dmWith(t.id);
    const n = (dm && S.unread[dm.id]) || 0;
    return [
      { label: `Message ${t.name}`, icon: "msg", run: () => openDm(t.id) },
      ch && !ch.dm && ch.status !== "archived" && { label: `Message @${t.name} in #${ch.name}`, icon: "at", run: () => (S.view !== "channel" ? openChannel(ch.id) : Promise.resolve()).then(() => mentionInComposer(t)) },
      dm && (n ? { label: "Mark as read", icon: "check", run: () => ((S.unread[dm.id] = 0), unreadChanged()) } : { label: "Mark as unread", icon: "circle", run: () => ((S.unread[dm.id] = 1), unreadChanged()) }),
      dm && { label: muted.has(dm.id) ? "Unmute notifications" : "Mute notifications", icon: muted.has(dm.id) ? "🔔" : "🔕", run: () => (muted.toggle(dm.id), renderSidebar(), updateTitle()) },
      { sep: true },
      { label: "Settings and memory", icon: "sliders", run: () => openAgent(t.id) },
      { label: "Open the chat session in Claude", icon: "ext", disabled: !sid, run: () => openAgentSession(t.id) },
    ];
  }

  function mentionInComposer(t) {
    const v = input.value;
    // A message that starts with a list keeps its first bullet: the mention goes on a line of its own.
    if (!new RegExp(`@${t.name}\\b`, "i").test(v))
      input.value = composerLists.startsWithItem(v) ? `@${t.name}\n${v.replace(/^(?:[ \t\u2007]*\n)+/, "")}` : `@${t.name} ${v.replace(/^\s+/, "")}`;
    input.focus();
    input.selectionStart = input.selectionEnd = input.value.length;
    autosize();
  }

  // Right-click anywhere on a channel, teammate or message; the keyboard's menu key or Shift+F10 on a focused one.
  function menuFor(target) {
    const ch = target.closest("#channels [data-ch]");
    if (ch) return [channelMenu(S.channels.find((c) => c.id === ch.dataset.ch)), ch];
    const p = target.closest("#people [data-person]");
    if (p) return [personMenu(byId(p.dataset.person)), p];
    const msg = target.closest("#messages .msg[data-id]:not(.sys)");
    if (msg) {
      const m = (S.msgs[S.current] || []).find((x) => x.id === msg.dataset.id);
      return m && [messageMenu(m), msg.querySelector(".m-more")];
    }
  }
  document.addEventListener("contextmenu", (e) => {
    // Links, selected text and the composer keep the system menu (Copy, Look Up, Paste).
    if (e.target.closest("a, textarea, input") || String(getSelection()).trim()) return;
    const found = menuFor(e.target);
    if (!found) return;
    e.preventDefault();
    openMenu(found[0], { x: e.clientX, y: e.clientY }, found[1]);
  });
  // Phones have no hover and no right-click: a long press on a message opens its menu.
  let pressTimer;
  $("messages").addEventListener(
    "touchstart",
    (e) => {
      const bubble = e.target.closest(".bubble");
      clearTimeout(pressTimer);
      if (!bubble || e.touches.length > 1 || e.target.closest("a, button, textarea, input, summary")) return;
      const { clientX: x, clientY: y } = e.touches[0];
      pressTimer = setTimeout(() => {
        const found = menuFor(bubble);
        if (found && menuEl.hidden) openMenu(found[0], { x, y }, found[1]);
      }, 500);
    },
    { passive: true },
  );
  for (const ev of ["touchend", "touchmove", "touchcancel"]) $("messages").addEventListener(ev, () => clearTimeout(pressTimer), { passive: true });
  // ⌘K: the channel search.
  document.addEventListener("keydown", (e) => {
    if (e.key === "k" && (e.metaKey || e.ctrlKey) && !e.altKey) {
      e.preventDefault();
      $("search").focus();
      $("search").select();
    }
  });
  $("theme-btn").addEventListener("click", (e) => {
    const cur = window.harmoniaTheme.get();
    const pick = (p) => ({ label: p[0].toUpperCase() + p.slice(1), icon: { system: "monitor", light: "sun", dark: "moon" }[p], checked: cur === p, run: () => window.harmoniaTheme.set(p) });
    openMenu([{ head: "Theme" }, pick("system"), pick("light"), pick("dark")], atButton(e.currentTarget), e.currentTarget);
  });
  $("mention-btn").addEventListener("click", () => {
    const at = input.selectionStart ?? input.value.length;
    const lead = at && !/\s/.test(input.value[at - 1]) ? " @" : "@";
    input.setRangeText(lead, at, input.selectionEnd ?? at, "end");
    input.focus();
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  document.addEventListener("keydown", (e) => {
    if (!(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) return;
    const found = menuFor(document.activeElement);
    if (!found) return;
    e.preventDefault();
    openMenu(found[0], atButton(document.activeElement), document.activeElement);
  });

  /** A button on a permission or tool-request card. True when the click was one. */
  function cardClick(e) {
    const b = e.target.closest("[data-perm], [data-tools]");
    if (!b) return false;
    const buttons = b.parentElement.querySelectorAll("button");
    buttons.forEach((x) => (x.disabled = true));
    const { mid, perm, tools } = b.dataset;
    api(`/api/channels/${S.current}/${perm ? "permission" : "tools"}`, { messageId: mid, decision: perm || tools }).catch((err) => {
      buttons.forEach((x) => (x.disabled = false));
      toast(err.message);
    });
    return true;
  }

  $("messages").addEventListener("click", async (e) => {
    const more = e.target.closest("[data-msg-menu]");
    if (more) {
      const m = (S.msgs[S.current] || []).find((x) => x.id === more.dataset.msgMenu);
      return m && openMenu(messageMenu(m), atButton(more), more);
    }
    const pickR = e.target.closest("[data-react-pick]");
    if (pickR) {
      const m = (S.msgs[S.current] || []).find((x) => x.id === pickR.dataset.reactPick);
      const mine = m && (m.meta?.reactions || []).find((r) => r.by === "user");
      return m && openMenu([{ emojis: QUICK, current: mine && mine.emoji, run: (em) => react(m.id, em) }], atButton(pickR), pickR);
    }
    const rx = e.target.closest("[data-react]");
    if (rx) return react(rx.dataset.mid, rx.dataset.react);
    const fv = e.target.closest("[data-file-view]");
    if (fv) return window.PictureViewer.open(fv.dataset.mid, fv.dataset.fileView);
    const fo = e.target.closest("[data-file-open]");
    if (fo) return fileAction(S.current, fo.dataset.fileOpen, "open");
    const who = e.target.closest("[data-person]");
    if (who) return openAgent(who.dataset.person);
    const fb = e.target.closest("[data-feedback]");
    if (fb) return window.Feedback.open((S.msgs[S.current] || []).find((x) => x.id === fb.dataset.feedback));
    const rp = e.target.closest("[data-reply]");
    if (rp) return setReply((S.msgs[S.current] || []).find((x) => x.id === rp.dataset.reply));
    const go = e.target.closest("[data-goto]");
    if (go) return gotoMessage(go.dataset.goto);
    const goOn = e.target.closest("[data-continue]");
    if (goOn) {
      goOn.disabled = true;
      return api(`/api/channels/${S.current}/continue`, { messageId: goOn.dataset.continue }).catch((err) => ((goOn.disabled = false), toast(err.message)));
    }
    const r = e.target.closest("[data-retry]");
    if (r) {
      r.disabled = true;
      return api(`/api/channels/${S.current}/retry`, { messageId: r.dataset.retry }).catch((err) => ((r.disabled = false), toast(err.message)));
    }
    cardClick(e);
  });

  // ---------- Typing bar ----------
  function renderTyping() {
    const act = S.activity[S.current] || {};
    const atEnd = stuck || nearBottom();
    // A typing bubble per teammate, like WhatsApp; what they're actually doing is in the tooltip and the sessions panel.
    $("typing").innerHTML = Object.entries(act)
      .map(([id, status]) => {
        const t = byId(id);
        if (!t) return "";
        const busyElsewhere = status && /^busy in /.test(status);
        return `<div class="typing-row" title="${esc(status || "")}" style="--c:${t.color}"><span class="avatar xs">${t.avatar}</span><span class="dots"><i></i><i></i><i></i></span>
          <span class="t-txt">${esc(t.name)} ${busyElsewhere ? `is ${esc(status)}` : "is typing"}</span>
          <button class="btn ghost sm stop" data-stop="${id}" title="Stop ${esc(t.name)}">${ic("stop", "xs")}Stop</button></div>`;
      })
      .join("");
    // The bar takes its height from the thread: when a row opens or closes, the end of the thread slides out of sight
    // under it while scrollTop stays. Keep the end in view if you were there.
    if (atEnd) toBottom();
    renderSubtitle();
  }
  $("typing").addEventListener("click", (e) => {
    const b = e.target.closest("[data-stop]");
    if (b) api(`/api/channels/${S.current}/stop`, { agentId: b.dataset.stop });
  });

  // ---------- Sessions panel ----------
  // The six teammate sessions. Each answers every channel, so its context and prompt cache carry over.
  const kTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n || 0));
  const cacheShare = (s) => (s.inputTotal ? Math.round((100 * s.cacheRead) / s.inputTotal) : null);

  function sessionRow(s) {
    const t = byId(s.agentId);
    if (!t) return "";
    const where = s.busyIn && S.channels.find((c) => c.id === s.busyIn);
    const status = s.busyIn
      ? `<span class="live">${where && where.id !== S.current ? `${esc(chLabel(where))} · ` : ""}${esc(s.activity || "thinking")}</span>`
      : s.sessionId ? `<span>idle${s.lastAt ? ` · ${ago(s.lastAt)}` : ""}</span>` : `<span>starts on the first message</span>`;
    const waiting = s.queue.length ? ` · ${s.queue.length} channel${s.queue.length > 1 ? "s" : ""} waiting` : "";
    const cache = cacheShare(s);
    const stats = s.sessionId && s.turns
      ? `<span class="ctx">${s.context ? `${kTok(s.context)} context · ` : ""}${cache !== null ? `${cache}% cached · ` : ""}${s.turns} turn${s.turns === 1 ? "" : "s"}</span>`
      : "";
    return `<li><button class="sess" style="--c:${t.color}" data-open-session="${s.agentId}" ${s.sessionId ? `title="Open ${esc(t.name)}'s session in the Claude app"` : "disabled"}>
      <span class="avatar sm">${t.avatar}${s.busyIn ? `<span class="presence busy"></span>` : ""}</span>
      <span class="two"><b><span>${esc(t.name)}</span>${s.busyIn ? `<span class="dot pulse"></span>` : ""}</b>
        <span class="sub">${status}${waiting}</span>${stats}</span>
      ${s.sessionId ? ic("ext", "xs") : ""}
    </button></li>`;
  }

  function jobRow(j, ch) {
    const t = byId(j.agentId);
    if (!t) return "";
    const [label] = STATUS[j.status] || [j.status];
    const status = j.status === "running"
      ? `<span class="live">${esc(j.activity || "starting")}</span>`
      : `<span>${label.toLowerCase()} · ${ago(j.endedAt || j.startedAt)}</span>`;
    return `<li class="sess-li"><button class="btn ghost icon sm sess-tx" data-transcript="${j.id}" data-ch="${ch.id}" title="Transcript of ${esc(j.id)}" aria-label="Transcript of ${esc(j.id)}">${ic("panel", "xs")}</button><button class="sess" style="--c:${t.color}" data-open-job="${j.id}" data-ch="${ch.id}" title="${j.status === "running" ? OPEN_WHEN_DONE : "Open in the Claude app"}">
      <span class="avatar sm">${t.avatar}</span>
      <span class="two"><b><span>${j.kind === "chat" ? esc(chLabel(ch)) : esc(j.title)}</span></b>
        <span class="sub">${j.kind === "job" ? `<span class="badge mono">${esc(j.id)}</span>` : "<span>chat</span>"} · ${esc(t.name)} · ${status}</span></span>
      ${ic("ext", "xs")}
    </button></li>`;
  }

  function renderSessions() {
    const ch = currentChannel();
    if (!ch) return;
    const jobs = (ch.jobs || []).slice().sort((a, b) => (b.endedAt || b.startedAt) - (a.endedAt || a.startedAt));
    const live = jobs.filter((j) => j.status === "running");
    const rest = jobs.filter((j) => j.status !== "running").slice(0, 25);
    const working = S.sessions.filter((x) => x.busyIn).length + live.length;
    $("sessions-count").textContent = working || "";
    $("sessions-count").title = working ? `${working} working` : "";
    $("sessions").innerHTML = `<div class="p-head"><b>Sessions</b><button class="btn ghost icon sm" data-sessions-close aria-label="Close the panel">${ic("x", "sm")}</button></div>
      <div class="p-scroll">
      <div class="group-h">Chat sessions</div>
      <ul>${S.sessions.map(sessionRow).join("")}</ul>
      <div class="group-h">Jobs in ${esc(ch.dm ? `the DM with ${chLabel(ch)}` : `#${ch.name}`)}</div>
      ${jobs.length ? "" : `<p class="s-empty">No jobs yet. When a teammate starts one, its Claude Code session shows up here.</p>`}
      ${live.length ? `<div class="group-h"><span class="dot pulse"></span>Running</div><ul>${live.map((j) => jobRow(j, ch)).join("")}</ul>` : ""}
      ${rest.length ? `<div class="group-h">Recent</div><ul>${rest.map((j) => jobRow(j, ch)).join("")}</ul>` : ""}
      <p class="s-hint">Each teammate chats in every channel from one session in the TeamAgents project, and does the real work in job sessions. Click one to open it in the Claude app; a running job opens once it ends.</p>
      </div>`;
  }

  async function openAgentSession(agentId) {
    try {
      await api(`/api/agents/${agentId}/open-session`, {});
      toast("Opening the session in Claude…");
    } catch (err) {
      toast(err.message);
    }
  }
  async function openJobSession(channelId, jobId) {
    try {
      await api(`/api/channels/${channelId}/open-session`, { jobId });
      toast("Opening the session in Claude…");
    } catch (err) {
      toast(err.message);
    }
  }
  document.addEventListener("click", (e) => {
    const tx = e.target.closest("[data-transcript]");
    if (tx) return openTranscript(tx.dataset.ch, tx.dataset.transcript);
    const s = e.target.closest("[data-open-session]");
    if (s) return openAgentSession(s.dataset.openSession);
    const o = e.target.closest("[data-open-job]");
    if (o) return openJobSession(o.dataset.ch, o.dataset.openJob);
    const st = e.target.closest("[data-stop-job]");
    if (st) {
      st.disabled = true;
      api(`/api/channels/${S.current}/stop-job`, { jobId: st.dataset.stopJob }).then((r) => toast(r.message), (err) => toast(err.message));
    }
  });

  // ---------- Job transcript ----------
  // A side panel with what a job's session said and ran (transcript.js). It takes the place of Sessions and Waiting on
  // you while it's open, and closes when you leave the channel.
  let tx; // { ch, job, view } while open
  function openTranscript(ch, job) {
    if (tx && tx.ch === ch && tx.job === job) return;
    closeTranscript();
    $("transcript").hidden = false;
    $("app").classList.add("transcript-open");
    const url = `/transcript.html?ch=${encodeURIComponent(ch)}&job=${encodeURIComponent(job)}`;
    tx = { ch, job, view: window.mountTranscript($("transcript"), { ch, job, onClose: closeTranscript, onPopout: () => window.open(url, "_blank", "noopener") }) };
  }
  function closeTranscript() {
    if (!tx) return;
    tx.view.destroy();
    tx = undefined;
    $("transcript").hidden = true;
    $("app").classList.remove("transcript-open");
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && tx && !e.defaultPrevented && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) (e.preventDefault(), closeTranscript());
  });

  function setSessionsOpen(open, remember = true) {
    $("app").classList.toggle("sessions-closed", !open);
    $("toggle-sessions").setAttribute("aria-pressed", String(open));
    if (remember) store.set("harmonia:sessions", open ? "1" : "0");
  }
  $("sessions").addEventListener("click", (e) => {
    if (e.target.closest("[data-sessions-close]")) setSessionsOpen(false);
  });
  $("toggle-sessions").addEventListener("click", () => {
    // From the "Waiting on you" panel, Sessions switches to the sessions panel.
    if (!$("asks").hidden) return setAsksOpen(false), setSessionsOpen(true);
    setSessionsOpen($("app").classList.contains("sessions-closed"));
  });

  // ---------- Waiting on you ----------
  // What this channel needs from you, in one list: teammates' messages that @mention you and are still open (meta.ask),
  // and permission and tool cards you haven't decided. It takes the sessions panel's place while it's open.
  const askDrafts = {}; // message id (or "id:n" for its nth question) → the answer you're typing
  const askSplitAsked = new Set(); // asks this window asked Mozart to split (ask-split.ts)
  let asksDrawn = ""; // what the panel shows, so it's only redrawn when that changes
  const isCard = (m) => m.kind === "permission" || m.kind === "tools";
  // A tidy close of an ask you've started answering stays on the list while it goes back open: the card isn't redrawn, so your cursor stays.
  const isWaiting = (m) =>
    !!(m.meta && (m.meta.ask?.open || (m.meta.ask?.tidied && holdsDraft(m)) || m.meta.permission?.status === "pending" || m.meta.toolRequest?.status === "pending"));

  /** The bubbles the same reply sent just before this one: often what the question is about. */
  function leadUp(list, i) {
    const out = [];
    for (let j = i - 1; j >= 0; j--) {
      const m = list[j];
      if (m.author !== list[i].author || (m.kind || "text") !== "text" || m.meta?.interim || list[j + 1].ts - m.ts > 5000) break;
      out.unshift(m);
    }
    return out;
  }
  const mdHtml = (text) => `<div class="text" dir="${textDir(text)}">${window.renderMarkdown(text, { people: S.people })}</div>`;

  // A message that asks several things: each question with the teammate's pick, the other answers and a box. A click
  // puts that answer in the question's box; Send sends the boxes as one "1. … 2. …" reply.
  function askQuestions(m, name, archived) {
    return m.meta.ask.questions
      .map((q, n) => {
        const key = `${m.id}:${n}`;
        const opt = (v, rec) =>
          v ? `<button class="btn outline sm ask-opt${(askDrafts[key] || "").trim() === v ? " on" : ""}" data-ask-pick="${key}" data-v="${esc(v)}"${rec ? ` title="${esc(name)}'s pick"` : ""}>${esc(v)}${rec ? `<span class="ask-rec">recommended</span>` : ""}</button>` : "";
        const opts = archived ? "" : opt(q.recommended, true) + opt(q.alternative, false) + opt(q.other, false);
        return `<div class="ask-q">
          <div class="ask-q-text" dir="${textDir(q.question)}"><b>${n + 1}.</b> ${esc(q.question)}</div>
          ${opts ? `<div class="ask-opts">${opts}</div>` : ""}
          ${archived ? "" : `<textarea class="ask-input" data-draft="${key}" rows="1" dir="auto" placeholder="Or write your answer…" aria-label="Answer ${n + 1}">${esc(askDrafts[key] || "")}</textarea>`}
        </div>`;
      })
      .join("");
  }
  // A split that arrives while you're typing in the single card (or it has your draft) waits until you leave it empty.
  const holdsSingle = (m) => !!(askDrafts[m.id] || "").trim() || document.activeElement?.dataset?.draft === m.id;
  const holdsDraft = (m) => {
    const own = (k) => k === m.id || k.startsWith(`${m.id}:`);
    return Object.keys(askDrafts).some((k) => own(k) && askDrafts[k].trim()) || own(document.activeElement?.dataset?.draft || "\0");
  };
  const splitOf = (m) => (m.meta?.ask?.questions?.length && !holdsSingle(m) ? m.meta.ask.questions : null);
  /** A question cut to its first words, for the reply: "CSS restyle or the full…?". No @, so quoting it wakes nobody. */
  const shortQuestion = (q) => {
    const plain = q.replace(/@(?=[\p{L}\d_])/gu, "").replace(/[?？؟]\s*$/, "").trim();
    const bare = plain.replace(/\s*\([^)]*\)/g, "").trim();
    const t = bare.length >= 8 ? bare : plain; // "(a) or (b)": keep the brackets
    const cut = t.length > 48 ? t.slice(0, 48).replace(/\s+\S*$/, "").replace(/[\s,;:]+$/, "") + "…" : t;
    return `${cut}?`;
  };
  /** The reply Send posts: your typed answer, or for a split message "1. question? → answer" per answered question. */
  const answerText = (m) =>
    splitOf(m)
      ? splitOf(m)
          .map((q, n) => [q, composerLists.plainLists(askDrafts[`${m.id}:${n}`] || "").trim(), n])
          .filter(([, a]) => a)
          .map(([q, a, n]) => `${n + 1}. ${shortQuestion(q.question)} → ${a}`)
          .join("\n")
      : composerLists.plainLists(askDrafts[m.id] || "").trim();

  function askItem(m, list, i, archived) {
    const t = byId(m.author);
    const name = t ? t.name : m.author;
    const before = isCard(m) ? [] : leadUp(list, i);
    const split = !isCard(m) && splitOf(m);
    const when = new Date(m.ts).toDateString() === new Date().toDateString() ? fmtTime(m.ts) : `${listTime(m.ts)} ${fmtTime(m.ts)}`;
    const reply = archived ? "" : `<textarea class="ask-input" data-draft="${m.id}" rows="1" dir="auto" placeholder="Reply to ${esc(name)}…" aria-label="Reply to ${esc(name)}">${esc(askDrafts[m.id] || "")}</textarea>`;
    return `<li class="ask" style="--c:${t ? t.color : "var(--muted-foreground)"}">
      <div class="ask-head"><span class="avatar xs">${t ? t.avatar : "🤖"}</span><b>${esc(name)}</b><span class="ask-time">${esc(when)}</span>
        <button class="ask-link" data-ask-show="${m.id}" title="Show it in the chat">Show in chat</button></div>
      ${before.length ? `<details class="ask-before" data-key="b${m.id}"><summary>What came before it</summary>${before.map((x) => mdHtml(x.text)).join("")}</details>` : ""}
      ${isCard(m) ? cardHtml(m, name) : `${split ? `<details class="ask-before" data-key="m${m.id}"><summary>The whole message</summary>${mdHtml(m.text)}</details>${askQuestions(m, name, archived)}` : `${mdHtml(m.text)}
      ${reply}`}
      <div class="ask-btns"><button class="btn outline sm" data-ask-done="${m.id}" title="Take it off the list without answering">Done</button>${archived ? "" : `<button class="btn default sm" data-ask-send="${m.id}">Send</button>`}</div>`}
    </li>`;
  }

  const growDraft = (el) => {
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight + 2, 200) + "px";
  };

  function renderAsks() {
    const ch = currentChannel();
    const list = S.msgs[S.current];
    if (!ch || !list) return;
    const waiting = list.filter(isWaiting);
    $("asks-count").textContent = waiting.length || "";
    const panel = $("asks");
    if (panel.hidden) return;
    const cleared = list
      .filter((m) => m.meta?.ask && !m.meta.ask.open && m.meta.ask.closedAt && !isWaiting(m))
      .sort((a, b) => b.meta.ask.closedAt - a.meta.ask.closedAt)
      .slice(0, 10);
    const archived = ch.status === "archived";
    // An open ask that may hold several questions: Mozart splits it once, and an "update" brings them.
    for (const m of waiting)
      if (!archived && m.meta?.ask && !m.meta.ask.questions && (m.text.match(/[?？؟]/g) || []).length >= 2 && !askSplitAsked.has(m.id)) {
        askSplitAsked.add(m.id);
        api(`/api/channels/${ch.id}/ask-split`, { messageId: m.id }).catch(() => {});
      }
    const key = JSON.stringify([ch.id, ch.name, archived, waiting.map((m) => [m.id, splitOf(m)?.length || 0]), cleared.map((m) => m.id), S.roster.map((t) => [t.name, t.avatar, t.color])]);
    if (key === asksDrawn) return;
    asksDrawn = key;
    // A new question mustn't take the cursor out of the answer you're typing, or close what you've opened.
    const active = document.activeElement;
    const typing = active?.dataset?.draft && { id: active.dataset.draft, from: active.selectionStart, to: active.selectionEnd };
    const opened = new Set([...panel.querySelectorAll("details[open]")].map((d) => d.dataset.key));
    panel.innerHTML = `<div class="p-head"><b>Waiting on you <span class="muted">· ${esc(ch.dm ? `the DM with ${chLabel(ch)}` : `#${ch.name}`)}</span></b><button class="btn ghost icon sm ask-x" data-ask-close aria-label="Close" title="Close">${ic("x", "sm")}</button></div>
      <div class="p-scroll">${waiting.length ? `<ul>${waiting.map((m) => askItem(m, list, list.indexOf(m), archived)).join("")}</ul>` : `<p class="s-empty">Nothing is waiting on you here.</p>`}
      ${cleared.length ? `<details class="ask-cleared" data-key="cleared"><summary>Recently cleared</summary><ul>${cleared.map((m) => `<li><button class="ask-link grow" data-ask-show="${m.id}" title="${esc(m.meta.ask.why ? `Closed: ${m.meta.ask.why}` : "Show it in the chat")}"><b>${esc(authorName(m.author))}</b> ${esc(snippet(m.text))}</button><button class="ask-link" data-ask-reopen="${m.id}">Reopen</button></li>`).join("")}</ul></details>` : ""}
      <p class="s-hint">Messages that @mention you, and requests for your OK. Replying or reacting to one clears it.</p></div>`;
    panel.querySelectorAll("details").forEach((d) => (d.open = opened.has(d.dataset.key)));
    panel.querySelectorAll(".ask-input").forEach(growDraft);
    clampLong(panel);
    const back = typing && panel.querySelector(`[data-draft="${typing.id}"]`);
    if (back) {
      back.focus();
      back.setSelectionRange(typing.from, typing.to);
    }
  }

  function setAsksOpen(open, remember = true) {
    $("asks").hidden = !open;
    $("app").classList.toggle("asks-open", open);
    $("toggle-asks").setAttribute("aria-pressed", String(open));
    $("toggle-sessions").setAttribute("aria-pressed", String(!open && !$("app").classList.contains("sessions-closed")));
    if (remember) store.set("harmonia:asks", open ? "1" : "0");
    asksDrawn = "";
    renderAsks();
  }
  // Only your click on the button opens the panel for a tidy (ask-tidy.ts): not a restored panel, not a channel switch.
  // The server closes the asks the conversation settled (it skips an unchanged channel), leaving out the ones you're answering.
  function tidyAsks() {
    const ch = currentChannel();
    const asks = (S.msgs[S.current] || []).filter((m) => m.meta?.ask?.open);
    if (!ch || ch.status === "archived" || !asks.length) return;
    api(`/api/channels/${ch.id}/ask-tidy`, { skip: asks.filter(holdsDraft).map((m) => m.id) }).catch(() => {});
  }
  $("toggle-asks").addEventListener("click", () => {
    const open = $("asks").hidden;
    setAsksOpen(open);
    if (open) tidyAsks();
  });
  // In a narrower window the side panel lies over the chat instead of beside it (style.css has the same width).
  const panelOverlays = () => matchMedia("(max-width: 1100px)").matches;
  /** × on either panel, and Esc, close the side panel: Waiting on you doesn't fall back to Sessions. */
  function closePanels() {
    if (!$("asks").hidden) setAsksOpen(false);
    setSessionsOpen(false);
  }
  // Esc cancels what's open, one thing a press, and with nothing left it closes the chat. A menu, a dialog and other
  // fields keep their own Esc, and one that ends an IME composition (a held key) isn't a new press.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
    if (S.view !== "channel" || !menuEl.hidden || document.querySelector("dialog[open]")) return;
    if (e.target.closest("input, select, textarea, [contenteditable]") && e.target !== $("input")) return;
    if (!pop.hidden) return (pop.hidden = true);
    if (replyTo) return setReply(null);
    if (tx) return closeTranscript();
    // A panel docked beside the chat isn't something to cancel: Esc leaves it as you had it, unless you're in it.
    const panel = !$("asks").hidden || !$("app").classList.contains("sessions-closed");
    if (panel && (panelOverlays() || e.target.closest(".panel"))) return closePanels();
    closeChannel();
  });

  async function sendAnswer(id) {
    const chId = S.current;
    const m = (S.msgs[chId] || []).find((x) => x.id === id);
    const field = $("asks").querySelector(`[data-draft^="${id}"]`);
    const btn = $("asks").querySelector(`[data-ask-send="${id}"]`);
    const text = m ? answerText(m) : "";
    if (!text) return field?.focus();
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      await api(`/api/channels/${chId}/messages`, { text, replyTo: id });
      for (const k of Object.keys(askDrafts)) if (k === id || k.startsWith(`${id}:`)) delete askDrafts[k];
    } catch (err) {
      if (btn) btn.disabled = false;
      toast(err.message);
    }
  }
  $("asks").addEventListener("input", (e) => {
    const id = e.target.dataset.draft;
    if (!id) return;
    composerLists.onInput(e, e.target);
    askDrafts[id] = e.target.value;
    growDraft(e.target);
    e.target.closest(".ask-q")?.querySelectorAll(".ask-opt").forEach((b) => b.classList.toggle("on", b.dataset.v === e.target.value.trim()));
  });
  $("asks").addEventListener("keydown", (e) => {
    const id = e.target.dataset.draft;
    if (id && composerLists.onKey(e, e.target)) return;
    if (id && e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      // In a split message Enter goes to the next question's box; the last box, or Cmd/Ctrl+Enter, sends.
      const [mid, n] = id.split(":");
      const next = n !== undefined && !e.metaKey && !e.ctrlKey && $("asks").querySelector(`[data-draft="${mid}:${+n + 1}"]`);
      if (next) return next.focus();
      sendAnswer(mid);
    }
  });
  // Leaving an empty single card lets a split that came meanwhile show, but not mid-click in the panel: a redraw between
  // mousedown and mouseup loses the click (Done, Show in chat). Focus moving within the panel waits for the next redraw;
  // a press that doesn't focus (WebKit buttons) redraws once it's let go.
  let asksPressed = false;
  $("asks").addEventListener("pointerdown", () => (asksPressed = true));
  addEventListener("pointerup", () => {
    if (asksPressed) setTimeout(() => ((asksPressed = false), renderAsks()));
  });
  $("asks").addEventListener("focusout", (e) => {
    const id = e.target.dataset?.draft;
    if (id && !id.includes(":") && !$("asks").contains(e.relatedTarget) && !asksPressed) setTimeout(renderAsks);
  });
  $("asks").addEventListener("click", (e) => {
    if (cardClick(e)) return;
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.askClose !== undefined) return closePanels();
    if (d.askSend) return sendAnswer(d.askSend);
    if (d.askPick) {
      // The same answer again takes it out of the box.
      askDrafts[d.askPick] = (askDrafts[d.askPick] || "").trim() === d.v ? "" : d.v;
      asksDrawn = "";
      return renderAsks();
    }
    if (d.askShow) {
      if (panelOverlays()) setAsksOpen(false);
      return gotoMessage(d.askShow);
    }
    const id = d.askDone || d.askReopen;
    if (id) api(`/api/channels/${S.current}/ask`, { messageId: id, open: !!d.askReopen }).catch((err) => toast(err.message));
  });

  // ---------- Views ----------
  const currentChannel = () => S.channels.find((c) => c.id === S.current);

  // A page with edits you haven't saved (a teammate's settings, the Setup page's settings) registers a guard, and every
  // way off the page (a channel, a DM, another page) asks it first, so a slip doesn't throw the edits away.
  const leaveGuards = [];
  const onLeave = (guard) => leaveGuards.push(guard);
  async function canLeave() {
    for (const guard of leaveGuards) if (!(await guard())) return false;
    return true;
  }
  /** Save / Discard / Keep editing. Resolves "save", "discard" or "keep" (Esc keeps editing). */
  function askUnsaved(text) {
    const d = $("leave-dialog");
    $("leave-text").textContent = text;
    d.returnValue = "";
    d.showModal();
    return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue || "keep"), { once: true }));
  }

  function showView(view) {
    if (view !== "channel") closeTranscript();
    S.view = view;
    $("channel-view").hidden = view !== "channel";
    $("agent-view").hidden = ["channel", "standby", "slack", "usage", "setup"].includes(view);
    $("slack-view").hidden = view !== "slack";
    $("usage-view").hidden = view !== "usage";
    $("setup-view").hidden = view !== "setup";
    $("standby-view").hidden = view !== "standby";
    $("setup-link").setAttribute("aria-current", view === "setup" ? "page" : "false");
    $("app").classList.remove("nav-open");
    renderSidebar();
    renderSlackStatus();
  }

  async function openChannel(id) {
    if (!(await canLeave())) return;
    if (tx && tx.ch !== id) closeTranscript();
    const switched = S.current !== id;
    if (switched) switchDraft(id);
    S.current = id;
    S.unread[id] = 0;
    saveUnread();
    store.set("harmonia:channel", id);
    store.set("harmonia:standby", "");
    showView("channel");
    const c = currentChannel();
    $("input").placeholder = window.HeadingOut.placeholder(c);
    renderSubtitle();
    renderStatus();
    renderTask();
    renderAttachBar();
    if (!S.msgs[id]) S.msgs[id] = await api(`/api/channels/${id}/messages`);
    renderSidebar();
    renderMessages();
    renderTyping();
    renderSessions();
    renderAsks();
    updateTitle();
    autosize();
    $("input").focus();
    if (switched) input.scrollTop = input.scrollHeight; // the caret is at the end of a restored draft
  }

  /**
   * No chat open, so none counts as being read. The one you left stays S.current: its unsent text is still in the box
   * when you open it again, and a reload stays on standby.
   */
  function closeChannel() {
    store.set("harmonia:standby", "1");
    showView("standby");
    document.activeElement?.blur();
    // In a narrow window the chat list is what "no chat" looks like.
    $("app").classList.toggle("nav-open", matchMedia("(max-width: 760px)").matches);
  }

  // ---------- ClickUp task ----------
  function renderTask() {
    const c = currentChannel();
    if (!c) return;
    $("ch-task").innerHTML = c.dm ? "" : c.task
      ? `<button class="badge mono task-pill" data-open-task title="Open ${esc(c.task.id)} in Chrome">${esc(c.task.id)}${ic("ext", "xs")}</button><button class="btn ghost icon sm task-edit" data-edit-task title="Change or remove the task" aria-label="Change the ClickUp task">${ic("pen", "xs")}</button>`
      : `<button class="badge task-add" data-edit-task title="Tag this channel with a ClickUp task">${ic("plus", "xs")}ClickUp task</button>`;
  }
  async function openTask(c) {
    try {
      await api(`/api/channels/${c.id}/open-task`, {});
      toast(`Opening ${c.task.id} in Chrome…`);
    } catch (err) {
      toast(err.message);
    }
  }
  let taskFor = null; // the channel the task dialog edits
  function editTask(c) {
    taskFor = c.id;
    // Prefill from the channel's name when it looks like a task (#abc-123 → ABC-123).
    const guess = (c.name.match(/^([a-z]+)-(\d+)/) || []).slice(1).join("-").toUpperCase();
    $("task-input").value = c.task ? c.task.id : guess;
    $("task-remove").hidden = !c.task;
    $("task-error").textContent = "";
    $("task-dialog").showModal();
    $("task-input").select();
  }
  $("ch-task").addEventListener("click", (e) => {
    const c = currentChannel();
    if (!c) return;
    if (e.target.closest("[data-open-task]")) return openTask(c);
    if (e.target.closest("[data-edit-task]")) editTask(c);
  });
  $("task-form").addEventListener("submit", async (e) => {
    const act = e.submitter && e.submitter.value;
    if (act !== "ok" && act !== "remove") return;
    e.preventDefault();
    const c = S.channels.find((x) => x.id === taskFor);
    if (!c) return $("task-dialog").close();
    try {
      const updated = await api(`/api/channels/${c.id}/task`, { task: act === "remove" ? "" : $("task-input").value });
      const i = S.channels.findIndex((x) => x.id === c.id);
      S.channels[i] = { ...updated, jobs: c.jobs };
      $("task-dialog").close();
      renderSidebar();
      renderTask();
    } catch (err) {
      $("task-error").textContent = err.message;
    }
  });

  // ---------- Channel status ----------
  function renderStatus() {
    const c = currentChannel();
    if (!c) return;
    const archived = c.status === "archived";
    $("archived-bar").hidden = !archived;
    $("composer").hidden = archived;
    renderAttachBar();
    $("ch-status").hidden = !c.status;
    $("ch-status").innerHTML = c.status ? `<span class="dot status-dot s-${c.status}" aria-hidden="true"></span><span class="st-label">${esc(statusLabel(c.status))}</span>${ic("down", "xs")}` : "";
    if (c.status) $("ch-status").setAttribute("aria-label", `Status: ${statusLabel(c.status)}. Change it`);
    const t = dmMate(c);
    $("ch-name").textContent = t ? t.name : c.name;
    $("ch-name").title = t ? t.name : `#${c.name}`;
    $("ch-av").innerHTML = t ? `<span class="avatar sm">${t.avatar}</span>` : ic("hash");
    $("ch-av").style.setProperty("--c", t ? t.color : chColor(c));
  }
  async function setStatus(c, status) {
    try {
      const updated = await api(`/api/channels/${c.id}/status`, { status });
      const i = S.channels.findIndex((x) => x.id === c.id);
      S.channels[i] = { ...updated, jobs: c.jobs };
      renderSidebar();
      if (c.id === S.current) (renderStatus(), renderMessages(), renderAsks());
      toast(status ? `#${c.name}: ${statusLabel(status)}.` : `#${c.name} has no status now.`);
    } catch (err) {
      toast(err.message);
    }
  }
  async function setPermissionMode(c, mode) {
    try {
      const updated = await api(`/api/channels/${c.id}/permission-mode`, { mode });
      const i = S.channels.findIndex((x) => x.id === c.id);
      S.channels[i] = { ...updated, jobs: c.jobs };
      if (c.id === S.current) renderSubtitle();
      toast(`#${c.name}: permissions set.`);
    } catch (err) {
      toast(err.message);
    }
  }
  $("ch-status").addEventListener("click", (e) => currentChannel() && openMenu(channelMenu(currentChannel()), atButton(e.currentTarget), e.currentTarget));
  $("ch-menu").addEventListener("click", (e) => currentChannel() && openMenu(channelMenu(currentChannel()), atButton(e.currentTarget), e.currentTarget));
  $("unarchive-btn").addEventListener("click", () => setStatus(currentChannel(), ""));

  // What a channel's jobs may do without asking, shown next to its folder: it's the riskiest setting in the app.
  const PERMISSION_MODES = {
    bypass: ["Runs without asking", "Jobs here run every command and edit without asking you."],
    acceptEdits: ["Asks before commands", "Jobs here edit files freely and ask before running commands."],
    ask: ["Asks first", "Jobs here ask before every edit and command."],
  };
  function permissionHtml(c) {
    if (c.dm) return "";
    const mode = c.permissionMode || S.defaultPermissionMode;
    const [label, tip] = PERMISSION_MODES[mode] || [];
    if (!label) return "";
    return `<button type="button" class="perm-mode pm-${mode}" data-perm-mode title="${esc(tip)}${c.permissionMode ? "" : " (the default)"} Click to change it.">${mode === "bypass" ? "⏵⏵ " : ""}${esc(label)}</button>`;
  }
  $("ch-folder").addEventListener("click", (e) => {
    const b = e.target.closest("[data-perm-mode]");
    const c = currentChannel();
    if (!b || !c) return;
    const pm = (id, label) => ({ label, checked: (c.permissionMode || S.defaultPermissionMode) === id, run: () => setPermissionMode(c, id) });
    openMenu([{ head: "Permissions" }, pm("bypass", "Run everything without asking"), pm("acceptEdits", "Edit files freely, ask before commands"), pm("ask", "Ask before edits and commands")], atButton(b), b);
  });

  /** The header's second line: the channel's folder and permissions. Who's typing shows over the composer, so this line
   * stays put while a teammate answers. */
  function renderSubtitle() {
    const c = currentChannel();
    if (!c) return;
    const el = $("ch-folder");
    const link = (S.slackLinks || []).find((l) => l.channelId === c.id);
    const t = dmMate(c);
    const where = link && (link.kind === "dm" ? "your Slack DM" : link.kind === "mate" ? `your Slack DM with ${t ? t.name : "them"}` : link.kind === "group" ? "a Slack group DM" : `Slack #${link.name || "channel"}`);
    el.innerHTML = `${t ? `<span>${esc(t.role)}</span>·` : ""}${ic("folder", "xs")}<span>${esc(c.cwd.replace(/^\/Users\/[^/]+/, "~"))}</span>${link ? `<span>· linked to ${esc(where)}</span>` : ""}${permissionHtml(c)}`;
    el.title = c.cwd;
  }

  // ---------- Unread (the badges, the window title, and the Dock icon through it) ----------
  function unreadChanged() {
    saveUnread();
    renderSidebar();
    updateTitle();
  }
  /** You're looking at the open channel again: it's read. The app calls this when it comes to the front. */
  function seen() {
    if (S.view === "channel" && S.current && S.unread[S.current] && window.Notifications.lookingAt(S.current)) {
      S.unread[S.current] = 0;
      unreadChanged();
    }
  }
  window.addEventListener("focus", () => setTimeout(seen, 0));

  async function openAgent(id) {
    if (!(await canLeave())) return;
    showView(id);
    window.AgentPage.render(id);
  }

  // ---------- Slack bridge (slack.ts): its light at the bottom left, and its page ----------
  /** The bridge's latest view (from the WebSocket or an answer), unless a newer one already came. */
  function setSlack(slack, links) {
    if (slack && S.slack && slack.rev < S.slack.rev) return;
    S.slack = slack || null;
    S.slackLinks = links || [];
  }
  function renderSlackStatus() {
    const el = $("slack-status");
    const s = S.slack || { configured: false };
    let cls, text;
    if (!s.configured) [cls, text] = ["off", "Slack off"];
    else if (!s.enabled) [cls, text] = ["off", "Slack off"];
    else if (s.state === "failed") [cls, text] = ["bad", "Slack needs you"];
    else if (s.state !== "ready") [cls, text] = ["wait", "Slack connecting…"];
    else if (!s.paired) [cls, text] = ["wait", "Slack: pair it"];
    else [cls, text] = ["ok", "Slack on"];
    el.className = `bridge-status ${cls}`;
    el.setAttribute("aria-current", S.view === "slack" ? "page" : "false");
    el.title = !s.configured
      ? "Talk to your teammates from Slack. Click to set it up."
      : [s.team && `Workspace: ${s.team}`, `Connection: ${s.enabled ? s.state : "off"}${s.detail && s.state !== "ready" ? ` (${s.detail})` : ""}`, s.paired ? `Works for ${s.ownerName || "you"}` : "Not paired yet: send the app the code on the Slack page"]
          .filter(Boolean)
          .join("\n");
    el.innerHTML = `<span class="dot ${cls}" aria-hidden="true"></span><span class="ts-text">${esc(text)}</span>`;
  }
  async function openSlack() {
    if (!(await canLeave())) return;
    showView("slack");
    renderSlackStatus();
    window.SlackPage.render();
  }
  $("slack-status").addEventListener("click", openSlack);

  // The tunnel (tunnel.ts) that lets an app elsewhere reach /mcp. Off, a click starts it; otherwise a click shows its menu.
  function renderTunnelStatus() {
    const el = $("tunnel-status");
    const t = S.tunnel || { state: "off", installed: false };
    const [cls, text] = { on: ["ok", "Tunnel on"], starting: ["wait", "Tunnel starting…"], failed: ["bad", "Tunnel failed"] }[t.state] || ["off", "Tunnel off"];
    el.className = `bridge-status ${cls}`;
    el.title =
      t.state === "on" ? `MCP address: ${t.mcpUrl}\nClick to copy it or stop the tunnel.`
      : t.state === "failed" ? `${t.detail || "The tunnel stopped."}\nClick to try again.`
      : t.state === "starting" ? `Waiting for the tunnel's address to go live. ${t.detail || ""}`.trim()
      : t.installed ? "Open a tunnel so an app elsewhere can reach Harmonia's MCP endpoint (cloudflared)."
      : "A tunnel needs cloudflared. Install it with: brew install cloudflared";
    el.innerHTML = `<span class="dot ${cls}" aria-hidden="true"></span><span class="ts-text">${esc(text)}</span>`;
    // Next to it: log in with Cloudflare, then a fixed address on one of your domains (it needs the tunnel off).
    const d = $("tunnel-domain");
    d.hidden = !t.installed || t.state === "on" || t.state === "starting";
    const label = t.login === "waiting" ? "Waiting for Cloudflare…" : !t.loggedIn ? "Login with Cloudflare" : t.hostname || "Set a domain";
    d.className = `bridge-status ${t.login === "failed" ? "bad" : t.loggedIn ? "ok" : "off"}`;
    d.title =
      t.login === "waiting" ? "Finish the login in the browser page Cloudflare opened. Click for its address."
      : t.login === "failed" ? `${t.loginDetail || "The login didn't finish."}\nClick to try again.`
      : !t.loggedIn ? "Log in to Cloudflare to give the tunnel an address on your own domain."
      : t.hostname ? `The tunnel starts at https://${t.hostname}. Click to change it.`
      : "Give the tunnel a fixed address on your Cloudflare domain.";
    d.innerHTML = `<span class="dot ${d.className.split(" ")[1]}" aria-hidden="true"></span><span class="ts-text">${esc(label)}</span>`;
  }
  const startTunnel = () => api("/api/tunnel/start", {}).then((t) => ((S.tunnel = t), renderTunnelStatus()), (err) => toast(err.message));
  const stopTunnel = () => api("/api/tunnel/stop", {}).then((t) => ((S.tunnel = t), renderTunnelStatus()), (err) => toast(err.message));
  $("tunnel-status").addEventListener("click", (e) => {
    const t = S.tunnel || { state: "off", installed: false };
    const b = e.currentTarget;
    const at = { x: b.getBoundingClientRect().left, y: b.getBoundingClientRect().top - 4 };
    if (!t.installed && t.state !== "on" && t.state !== "starting")
      return openMenu([{ info: "A tunnel needs cloudflared. Install it in Terminal, then click again:" }, { label: "Copy “brew install cloudflared”", icon: "copy", run: () => copy("brew install cloudflared", "Command") }], at, b);
    if (t.state === "off") return startTunnel();
    openMenu(
      [
        t.state === "on" && { info: t.mcpUrl },
        t.state === "on" && { label: "Copy the MCP address", icon: "copy", run: () => copy(t.mcpUrl, "MCP address") },
        t.state === "starting" && { info: "Waiting for cloudflared's address…" },
        t.state === "failed" && { info: t.detail || "The tunnel stopped." },
        t.state === "failed" && { label: "Try again", icon: "refresh", run: startTunnel },
        { label: "Stop the tunnel", icon: "stop", danger: true, run: stopTunnel },
      ],
      at,
      b,
    );
  });
  const setTunnel = (t) => ((S.tunnel = t), renderTunnelStatus());
  $("tunnel-domain").addEventListener("click", (e) => {
    const t = S.tunnel || {};
    if (t.login === "waiting") {
      const b = e.currentTarget;
      const at = { x: b.getBoundingClientRect().left, y: b.getBoundingClientRect().top - 4 };
      return openMenu([{ info: "Finish the login on the Cloudflare page in your browser." }, t.loginUrl && { label: "Copy the login address", icon: "copy", run: () => copy(t.loginUrl, "Login address") }], at, b);
    }
    if (!t.loggedIn) return api("/api/tunnel/login", {}).then(setTunnel, (err) => toast(err.message));
    $("tunnel-host").value = t.hostname || "";
    $("tunnel-error").textContent = "";
    $("tunnel-dialog").showModal();
    $("tunnel-host").select();
  });
  $("tunnel-form").addEventListener("submit", async (e) => {
    if (!e.submitter || e.submitter.value !== "ok") return;
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    $("tunnel-error").textContent = "Setting up the tunnel…";
    try {
      setTunnel(await api("/api/tunnel/domain", { hostname: $("tunnel-host").value }));
      $("tunnel-dialog").close();
    } catch (err) {
      $("tunnel-error").textContent = err.message;
    }
    btn.disabled = false;
  });
  async function openSetup() {
    if (!(await canLeave())) return;
    showView("setup");
    window.SetupPage.render();
  }
  $("setup-link").addEventListener("click", openSetup);

  // The plan-usage meters at the top of the sidebar open the Usage page (usage-page.js).
  async function openUsage() {
    if (!(await canLeave())) return;
    showView("usage");
    window.UsagePage.render();
  }
  $("usage").addEventListener("click", openUsage);

  // ---------- Window title ----------
  function updateTitle() {
    // Muted channels keep their count in the list, but not on the Dock.
    const n = Object.entries(S.unread).reduce((a, [id, k]) => a + (muted.has(id) || !S.channels.some((c) => c.id === id) ? 0 : k), 0);
    document.title = n ? `(${n}) Harmonia` : "Harmonia";
  }

  // ---------- Composer ----------
  const input = $("input");
  const pop = $("mention-pop");
  let popItems = [], popSel = 0;

  function autosize() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 220) + "px";
    $("send").disabled = !input.value.trim() && !pendingOf().length;
  }

  function mentionQuery() {
    const before = input.value.slice(0, input.selectionStart);
    const m = before.match(/(^|\s)@([\p{L}\d_]*)$/u);
    return m ? m[2].toLowerCase() : null;
  }

  function updatePop() {
    const q = mentionQuery();
    popItems = q === null ? [] : S.roster.filter((t) => t.name.toLowerCase().startsWith(q));
    if (!popItems.length) return (pop.hidden = true);
    popSel = Math.min(popSel, popItems.length - 1);
    pop.innerHTML = popItems
      .map((t, i) => `<button type="button" class="${i === popSel ? "sel" : ""}" data-pick="${t.id}"><span class="mp-av" style="--c:${t.color}">${t.avatar}</span><b>${esc(t.name)}</b><span class="mp-role">${esc(t.role)}</span></button>`)
      .join("");
    pop.hidden = false;
  }

  function pick(t) {
    const before = input.value.slice(0, input.selectionStart);
    const after = input.value.slice(input.selectionStart);
    const start = before.replace(/@[\p{L}\d_]*$/u, "");
    input.value = `${start}@${t.name} ${after}`;
    input.selectionStart = input.selectionEnd = start.length + t.name.length + 2;
    pop.hidden = true;
    autosize();
  }

  pop.addEventListener("mousedown", (e) => {
    const b = e.target.closest("[data-pick]");
    if (b) {
      e.preventDefault();
      pick(byId(b.dataset.pick));
    }
  });

  // What you haven't sent waits in its own chat, as the attached files do (pending, below).
  const drafts = {}; // channel id → { text, reply }, for the chats you're not in

  function showDraft(d) {
    input.value = d.text;
    replyTo = d.reply;
    renderReply();
  }

  function switchDraft(id) {
    if (S.current) drafts[S.current] = { text: input.value, reply: replyTo };
    showDraft(drafts[id] || { text: "", reply: null });
    input.selectionStart = input.selectionEnd = input.value.length;
    pop.hidden = true;
    popSel = 0;
  }

  // A message that didn't go out returns to the chat it was written in, unless something newer was written there.
  function restoreDraft(chId, text, reply) {
    const here = chId === S.current;
    const now = here ? { text: input.value, reply: replyTo } : drafts[chId];
    const back = { text: now.text || text, reply: now.reply || reply };
    if (!here) return void (drafts[chId] = back);
    showDraft(back);
    autosize();
  }

  // On a Mac, Home and End only scroll. In a message box they go to the ends of the line as you see it, or with Cmd or
  // Ctrl to the ends of the whole text, and Shift selects. "backward" and "forward" are logical, so Hebrew works too.
  if (/Mac/.test(navigator.platform))
    document.addEventListener("keydown", (e) => {
      if ((e.key !== "Home" && e.key !== "End") || e.altKey || e.isComposing || e.keyCode === 229 || !e.target.matches("#input, .ask-input")) return;
      e.preventDefault();
      const all = e.metaKey || e.ctrlKey;
      getSelection().modify(e.shiftKey ? "extend" : "move", e.key === "Home" ? "backward" : "forward", all ? "documentboundary" : "lineboundary");
      if (all) e.target.scrollTop = e.key === "Home" ? 0 : e.target.scrollHeight; // moving the caret this way doesn't scroll to it
      if (!pop.hidden) updatePop(); // the caret may have left the @word
    });

  input.addEventListener("input", (e) => {
    composerLists.onInput(e, input);
    autosize();
    if (drawnAll) ((drawnAll = false), trimTop()); // back from the browser's find
    popSel = 0;
    updatePop();
  });
  input.addEventListener("keydown", (e) => {
    if (!pop.hidden) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        popSel = (popSel + (e.key === "ArrowDown" ? 1 : -1) + popItems.length) % popItems.length;
        return updatePop();
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        return pick(popItems[popSel]);
      }
      if (e.key === "Escape") return e.preventDefault(), (pop.hidden = true);
    }
    if (e.key === "Escape" && replyTo) return e.preventDefault(), setReply(null);
    if (composerLists.onKey(e, input)) return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      $("composer").requestSubmit();
    }
  });

  $("reply-bar").addEventListener("click", (e) => {
    if (e.target.closest("[data-reply-cancel]")) setReply(null);
    else if (replyTo) gotoMessage(replyTo.id);
  });

  $("composer").addEventListener("submit", async (e) => {
    e.preventDefault();
    const chId = S.current;
    const text = composerLists.plainLists(input.value).trim();
    const files = pendingOf(chId);
    if (!text && !files.length) return;
    if (files.some((a) => a.status === "failed")) return toast("A file didn't upload. Click it to try again, or take it off.");
    const re = replyTo;
    input.value = "";
    autosize();
    setReply(null);
    window.Notifications.askPermission();
    // Files still uploading go out with the message once they're up.
    if (files.some((a) => a.status === "uploading")) {
      $("send").disabled = true;
      await Promise.all(files.map((a) => a.upload));
      if (files.some((a) => a.status === "failed")) {
        restoreDraft(chId, text, re);
        return toast("A file didn't upload. Click it to try again, or take it off.");
      }
    }
    // A file attached meanwhile, still uploading, waits for the next message.
    const ready = files.filter((a) => a.status === "ready");
    pending[chId] = files.filter((a) => a.status !== "ready");
    renderAttachBar();
    if (!text && !ready.length) return;
    try {
      await api(`/api/channels/${chId}/messages`, { text, ...(re && { replyTo: re.id }), ...(ready.length && { files: ready.map((a) => a.id) }) });
      ready.forEach(forget);
    } catch (err) {
      pending[chId] = [...ready, ...pendingOf(chId)];
      restoreDraft(chId, text, re);
      renderAttachBar();
      toast(err.message);
    }
  });

  // ---------- Attaching files: 📎, drop them on the channel, or paste them ----------
  // Each file uploads as soon as it's attached (it waits on the server for the message), so sending is quick. The
  // files wait per channel: switch channels and they're still there when you come back.
  const pending = {}; // channel id → [{ key, file, name, size, type, preview, status: "uploading" | "ready" | "failed", id, error, upload }]
  const pendingOf = (chId = S.current) => (pending[chId] ||= []);
  const forget = (a) => a.preview && URL.revokeObjectURL(a.preview);
  let attachKey = 0;

  function attach(fileList) {
    const ch = currentChannel();
    if (!ch || S.view !== "channel" || ch.status === "archived") return;
    const list = pendingOf(ch.id);
    const files = [...fileList].filter((f) => f && f.size !== undefined);
    const room = MAX_FILES - list.length;
    if (files.length > room) toast(`Up to ${MAX_FILES} files on one message.`);
    for (const file of files.slice(0, Math.max(0, room))) {
      if (file.size > MAX_FILE) {
        toast(`${file.name} is ${fileSize(file.size)}. Files are up to ${fileSize(MAX_FILE)}.`);
        continue;
      }
      const a = { key: ++attachKey, file, name: file.name || "file", size: file.size, type: file.type || "", preview: INLINE_IMAGE.test(file.type) ? URL.createObjectURL(file) : "" };
      list.push(a);
      upload(ch.id, a);
    }
    renderAttachBar();
    autosize();
    input.focus();
  }

  function upload(chId, a) {
    a.status = "uploading";
    a.error = "";
    a.upload = fetch(`/api/channels/${chId}/upload`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(a.name), "x-file-type": a.type },
      body: a.file,
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || res.statusText);
        Object.assign(a, { status: "ready", id: data.id, name: data.name, type: data.type });
      })
      .catch((err) => Object.assign(a, { status: "failed", error: err.message || "Upload failed" }))
      .finally(() => chId === S.current && renderAttachBar());
    renderAttachBar();
  }

  function renderAttachBar() {
    const ch = currentChannel();
    const list = ch && ch.status !== "archived" ? pendingOf(ch.id) : [];
    const bar = $("attach-bar");
    bar.hidden = !list.length;
    bar.innerHTML = list
      .map((a) => {
        const sub = a.status === "uploading" ? "uploading…" : a.status === "failed" ? `${a.error} · click to try again` : fileSize(a.size);
        return `<div class="att ${a.status}" title="${esc(a.status === "failed" ? `${a.name}: ${a.error}` : a.name)}">
          <button type="button" class="att-main" ${a.status === "failed" ? `data-att-retry="${a.key}"` : "tabindex=\"-1\""}>${a.preview ? `<img src="${a.preview}" alt="">` : fileBadge(a.name, a.type)}
            <span class="att-info"><span class="att-name" dir="auto">${esc(a.name)}</span><span class="att-sub">${esc(sub)}</span></span></button>
          <button type="button" class="att-x" data-att-remove="${a.key}" aria-label="Take off ${esc(a.name)}" title="Take it off">${ic("x", "xs")}</button>
        </div>`;
      })
      .join("");
    autosize();
  }
  $("attach-bar").addEventListener("click", (e) => {
    const list = pendingOf();
    const rm = e.target.closest("[data-att-remove]");
    if (rm) {
      const i = list.findIndex((a) => a.key === Number(rm.dataset.attRemove));
      if (i >= 0) forget(list.splice(i, 1)[0]);
      renderAttachBar();
      return input.focus();
    }
    const again = e.target.closest("[data-att-retry]");
    const a = again && list.find((x) => x.key === Number(again.dataset.attRetry));
    if (a) upload(S.current, a);
  });

  $("attach").addEventListener("click", () => $("file-input").click());
  $("file-input").addEventListener("change", (e) => {
    attach(e.target.files);
    e.target.value = "";
  });

  // A file pasted in the composer (a screenshot, an image copied from a page, a file copied in the Finder) is attached.
  // Text copied from Word or Excel also carries a picture of itself: then the text wins.
  input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    const text = e.clipboardData.getData("text/plain");
    if (text.trim() && !files.some((f) => text.includes(f.name))) return;
    e.preventDefault();
    const at = new Date().toTimeString().slice(0, 8).replace(/:/g, ".");
    attach(files.map((f) => (/^image\.\w+$/.test(f.name) ? new File([f], `Pasted image ${at}.${f.name.split(".").pop()}`, { type: f.type }) : f)));
  });

  // Drop files anywhere on the channel. A file dropped anywhere else does nothing (the window doesn't open it).
  let dropHide;
  const canDrop = () => S.view === "channel" && currentChannel() && currentChannel().status !== "archived";
  const dragsFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  document.addEventListener("dragover", (e) => {
    if (!dragsFiles(e)) return;
    e.preventDefault();
    const ok = canDrop() && !!e.target.closest?.("#channel-view");
    e.dataTransfer.dropEffect = ok ? "copy" : "none";
    if (ok) {
      $("drop-where").textContent = chLabel(currentChannel());
      $("drop-zone").hidden = false;
    }
    clearTimeout(dropHide);
    dropHide = setTimeout(() => ($("drop-zone").hidden = true), 150);
  });
  document.addEventListener("drop", (e) => {
    if (!dragsFiles(e)) return;
    e.preventDefault();
    $("drop-zone").hidden = true;
    if (canDrop() && e.target.closest?.("#channel-view")) attach(e.dataTransfer.files);
  });

  // ---------- New channel ----------
  // As store.ts's createChannel names it, so you see the name before you create it.
  const channelSlug = (name) => name.toLowerCase().replace(/[^\p{L}\d]+/gu, "-").replace(/^-|-$/g, "") || "channel";
  function showSlug() {
    $("new-channel-name").removeAttribute("aria-invalid");
    const name = $("new-channel-name").value.trim();
    $("new-channel-slug").classList.remove("bad");
    // No preview for a name the server is going to refuse (its rule comes with the state).
    const ok = new RegExp(S.channelName).test(name);
    $("new-channel-slug").textContent = ok && channelSlug(name) !== name ? `Will be created as #${channelSlug(name)}` : "";
  }
  const folderExists = (path) => api("/api/folder-check", { path }).then((r) => r.exists, () => true);
  let folderTimer;
  function checkFolder() {
    clearTimeout(folderTimer);
    const field = $("new-channel-cwd");
    folderTimer = setTimeout(async () => {
      const path = field.value.trim();
      const ok = !path || (await folderExists(path));
      if (field.value.trim() !== path) return; // typed on since
      field.setAttribute("aria-invalid", String(!ok));
      $("new-channel-folder").textContent = !path ? "" : ok ? "✓ Folder found" : "No such folder";
      $("new-channel-folder").classList.toggle("bad", !ok);
    }, 250);
  }
  $("new-channel-name").addEventListener("input", showSlug);
  $("new-channel-cwd").addEventListener("input", checkFolder);
  $("add-channel").addEventListener("click", async () => {
    $("new-channel-form").reset();
    $("new-channel-error").textContent = "";
    $("new-channel-slug").textContent = "";
    $("new-channel-slug").classList.remove("bad");
    $("new-channel-name").removeAttribute("aria-invalid");
    // The current channel's folder, if it's still there; else the default working folder.
    const here = currentChannel()?.cwd;
    $("new-channel-cwd").value = here || S.defaultCwd;
    checkFolder();
    $("new-channel").showModal();
    if (here && here !== S.defaultCwd && !(await folderExists(here)) && $("new-channel-cwd").value === here) {
      $("new-channel-cwd").value = S.defaultCwd;
      checkFolder();
    }
    // Your Claude projects (the folders your Claude Code sessions run in), offered for the folder.
    api("/api/projects").then(
      (list) => ($("new-channel-projects").innerHTML = list.map((p) => `<option value="${esc(p.path)}" label="${esc(p.name)}"></option>`).join("")),
      () => {},
    );
  });
  $("new-channel-form").addEventListener("submit", async (e) => {
    if (e.submitter?.value !== "ok") return;
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const ch = await api("/api/channels", { name: f.get("name"), cwd: f.get("cwd") });
      S.previews[ch.id] = { author: "system", text: "", ts: Date.now() };
      $("new-channel").close();
      if (!S.channels.find((c) => c.id === ch.id)) S.channels.push(ch);
      openChannel(ch.id);
    } catch (err) {
      // Point at the field that's wrong. A name's error goes right under it, a folder's at the bottom.
      const folder = /folder/i.test(err.message);
      $("new-channel-error").textContent = folder ? err.message : "";
      $("new-channel-slug").textContent = folder ? $("new-channel-slug").textContent : err.message;
      $("new-channel-slug").classList.toggle("bad", !folder);
      const field = folder ? $("new-channel-cwd") : $("new-channel-name");
      field.setAttribute("aria-invalid", "true");
      field.focus();
    }
  });

  // ---------- Live updates ----------
  function setRoster(roster) {
    S.roster = roster;
    S.people = Object.fromEntries(S.roster.map((t) => [t.name.toLowerCase(), { name: t.name, color: t.color }]));
    S.people[S.user.toLowerCase()] = { name: S.user, color: "var(--me-text)", me: true };
  }

  function onEvent(e) {
    if (e.type === "headingOut") {
      S.headingOut = e.headingOut;
      window.HeadingOut.render();
    } else if (e.type === "message") {
      const m = e.message;
      // A chat that isn't loaded yet stays so: openChannel fetches the whole of it.
      const list = S.msgs[e.channelId];
      if (list?.some((x) => x.id === m.id)) return;
      list?.push(m);
      if (m.kind !== "status") S.previews[e.channelId] = m;
      const here = e.channelId === S.current && S.view === "channel";
      if (here) {
        if (list) appendMessage(m);
        renderSessions();
        renderAsks();
        if (m.kind === "permission" && m.meta.permission.jobId) refreshJobCards(e.channelId, m.meta.permission.jobId); // its "Show the request" link
        // Screen readers hear each new message once, not the whole list again.
        if (m.author !== "user" && m.kind !== "status" && !m.meta?.interim)
          $("announce").textContent = `${m.author === "system" ? "" : `${authorName(m.author)}: `}${{ permission: "needs your OK", tools: "asks for a tool", job: "started a job" }[m.kind] || snippet(m.text || "")}`;
      }
      // Unread unless you're looking at it: in another channel, or Harmonia isn't the app in front.
      if (m.author !== "user" && m.author !== "system" && m.kind !== "status" && !m.meta?.interim && !window.Notifications.lookingAt(e.channelId)) {
        S.unread[e.channelId] = (S.unread[e.channelId] || 0) + 1;
        saveUnread();
        updateTitle();
      }
      renderSidebar();
      window.Notifications.notify(e.channelId, m);
    } else if (e.type === "update") {
      const list = S.msgs[e.channelId] || [];
      const i = list.findIndex((m) => m.id === e.message.id);
      if (i >= 0) list[i] = e.message;
      // A tidy close of an ask you've started answering: it goes straight back open (kept), your text is still in askDrafts.
      const ask = e.message.meta?.ask;
      if (ask && !ask.open && ask.tidied && holdsDraft(e.message)) api(`/api/channels/${e.channelId}/ask`, { messageId: e.message.id, open: true }).catch(() => {});
      if (S.previews[e.channelId]?.id === e.message.id) S.previews[e.channelId] = e.message;
      if (e.channelId === S.current) {
        const old = document.querySelector(`.msg[data-id="${e.message.id}"]`);
        if (old) old.outerHTML = msgHtml(e.message, list[i - 1]);
        renderAsks();
      }
    } else if (e.type === "activity") {
      const a = (S.activity[e.channelId] ||= {});
      if (e.status) a[e.agentId] = e.status;
      else delete a[e.agentId];
      if (e.channelId === S.current) renderTyping();
    } else if (e.type === "channel") {
      const i = S.channels.findIndex((c) => c.id === e.channel.id);
      if (i >= 0) S.channels[i] = e.channel;
      else S.channels.push(e.channel);
      renderSidebar();
      if (e.channel.id === S.current) (renderStatus(), renderTask(), renderTicks(), renderAsks());
    } else if (e.type === "job") {
      const ch = S.channels.find((c) => c.id === e.channelId);
      if (ch) {
        ch.jobs = ch.jobs || [];
        const i = ch.jobs.findIndex((j) => j.id === e.job.id);
        window.Notifications.notifyJob(e.channelId, i >= 0 ? ch.jobs[i] : null, e.job);
        if (i >= 0) ch.jobs[i] = e.job;
        else ch.jobs.push(e.job);
      }
      refreshJobCards(e.channelId, e.job.id);
      if (e.channelId === S.current) renderSessions();
      renderSidebar();
      if (S.view !== "channel") window.AgentPage.refreshSession?.();
    } else if (e.type === "slack") {
      setSlack(e.slack, e.links);
      renderSlackStatus();
      renderSubtitle();
      window.SlackPage.update();
    } else if (e.type === "appUpdate") {
      renderUpdate(e.update);
    } else if (e.type === "usage") {
      S.usage = e.usage;
      window.PlanUsage.render();
    } else if (e.type === "sessions") {
      S.sessions = e.sessions;
      renderSessions();
      renderSidebar();
      if (S.view !== "channel") window.AgentPage.refreshSession?.();
    } else if (e.type === "tunnel") {
      S.tunnel = e.tunnel;
      renderTunnelStatus();
    } else if (e.type === "senders") {
      S.senders = e.senders;
      if (S.view === "channel" && S.current) renderMessages();
      window.SetupPage.senders?.(e.senders);
    } else if (e.type === "roster") {
      setRoster(e.roster);
      renderSidebar();
      if (S.view === "channel" && S.current) {
        renderMessages();
        renderTyping();
        renderSessions();
        renderAsks();
      }
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && S.current) {
      seen();
      refreshCli();
      window.PlanUsage.refresh();
    }
  });

  let retry = 0;
  function connect() {
    const ws = new WebSocket(`ws://${location.host}/ws`);
    ws.onmessage = (ev) => onEvent(JSON.parse(ev.data));
    ws.onopen = async () => {
      if (retry) {
        S.msgs = {};
        S.slack = null; // the server may have restarted with a lower rev (a clock that stepped back), so take its view whatever it is
        await boot();
      }
      retry = 0;
    };
    ws.onclose = () => setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
  }

  async function boot() {
    const st = await api("/api/state");
    S.user = st.user;
    $("me-name").textContent = S.user;
    $("me-av").textContent = (S.user || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    S.models = st.models;
    S.efforts = st.efforts;
    S.sessions = st.sessions;
    S.headingOut = st.headingOut;
    window.TEAM_TASK_BASE = st.clickupWorkspace ? `https://app.clickup.com/t/${st.clickupWorkspace}/` : "";
    window.TEAM_TASK_PREFIX = st.clickupTaskPrefix || "";
    S.defaultPermissionMode = st.defaultPermissionMode;
    $("task-input").placeholder = `${window.TEAM_TASK_PREFIX || "ABC"}-123`;
    S.usage = st.usage || null;
    renderUpdate(st.update);
    window.PlanUsage.render();
    S.chatModels = st.chatModels;
    S.chatEfforts = st.chatEfforts;
    S.compactChoices = st.compactChoices;
    S.compactDefaults = st.compactDefaults;
    S.channels = st.channels;
    S.previews = st.previews || {};
    S.defaultCwd = st.defaultCwd;
    S.channelName = st.channelName;
    setRoster(st.roster);
    setSlack(st.slack, st.slackLinks);
    S.senders = st.senders || [];
    renderSlackStatus();
    S.tunnel = st.tunnel;
    renderTunnelStatus();
    S.activity = {};
    for (const [cid, list] of Object.entries(st.activity)) S.activity[cid] = Object.fromEntries(list.map((a) => [a.agentId, a.status]));
    $("stub-badge").hidden = !st.stub;
    // Your last choice wins; with none, open it when there's room for it beside the chat.
    const saved_ = store.get("harmonia:sessions");
    setSessionsOpen(saved_ ? saved_ === "1" : innerWidth > 1100, false);
    setAsksOpen(store.get("harmonia:asks") === "1", false);
    const saved = store.get("harmonia:channel");
    const live = S.channels.filter((c) => c.status !== "archived");
    const last = S.channels.some((c) => c.id === saved) ? saved : (live[0] || S.channels[0]).id;
    if (store.get("harmonia:standby")) (S.current = last), closeChannel();
    else await openChannel(last);
    window.HeadingOut.render();
    refreshCli();
    // Something Harmonia needs is missing: open the page that says what.
    api("/api/setup").then((r) => r.checks.some((c) => !c.ok && !c.info) && openSetup()).catch(() => {});
  }

  // Shared with agent-page.js.
  window.TeamApp = { start: () => boot().then(connect), onLeave, askUnsaved, S, $, api, esc, byId, ago, toast, openChannel, openDm, chLabel, seen, openMenu, openAgentSession, currentChannel, kTok, STATUS, setSlack, renderSlackStatus, store, muted, fileUrl, INLINE_IMAGE, fileAction, quoteHtml, replyTextOf, chLabel };

  // heading-out.js puts the real one here. Without that file the chat still has to open and connect.
  window.HeadingOut = { render() {}, placeholder: (c) => `Message ${chLabel(c)}` };

  window.addEventListener("resize", autosize);
  setInterval(() => (S.view === "channel" && renderSessions(), window.PlanUsage.render()), 60_000); // keep "x min ago" and the pace marker fresh
  setInterval(() => !document.hidden && window.PlanUsage.refresh(), 5 * 60_000); // your other Claude use moves it too
  setInterval(() => {
    const ch = S.view === "channel" && currentChannel();
    if (ch) (ch.jobs || []).filter((j) => j.status === "running").forEach((j) => refreshJobCards(ch.id, j.id));
  }, 5000); // running jobs' elapsed time
})();
