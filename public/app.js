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
    view: "channel", // "channel" | "list" (a phone's home screen) | "slack" | "usage" | "setup" | "phones" | agent id
    device: null, // { id, name } when the page is served to a paired phone (phones.ts)
    msgs: {}, // channelId → Message[]
    activity: {}, // channelId → { agentId: status }
    unread: {},
    defaultCwd: "",
    cli: null,
    usage: null, // { fiveHour: { utilization, resetsAt }, sevenDay: {...}, at }
    sessions: [], // the six chat sessions: { agentId, sessionId, busyIn, activity, queue, turns, cost, context, cacheRead, inputTotal }
    chatModels: {},
    chatEfforts: [],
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
  // ---------- On a phone ----------
  // PHONE is the layout: one screen at a time, the channel list first. The same query as style.css, and only the size
  // counts, so a narrow window on the Mac gets it too. TOUCH is a finger instead of a mouse (an iPad has the wide layout).
  const PHONE = matchMedia("(max-width: 760px), (max-width: 960px) and (max-height: 500px) and (pointer: coarse)");
  const TOUCH = matchMedia("(pointer: coarse)");
  const NATIVE = window.HarmoniaNative?.platform === "ios"; // inside the iOS app
  const root = document.documentElement;
  root.classList.toggle("native-ios", NATIVE);
  /** The page isn't at the Mac: what opens a window there, or changes the Mac itself, is left out (the server refuses it too). */
  const away = () => NATIVE || !!S.device;
  const markAway = () => root.classList.toggle("paired-phone", away()); // hides [data-mac-only]
  markAway();
  const nativeSettings = () => window.webkit?.messageHandlers?.harmonia?.postMessage({ type: "settings" });
  $("native-settings").addEventListener("click", nativeSettings);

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
    return { list: () => [...set], has: (id) => set.has(id), toggle: (id) => (set.has(id) ? set.delete(id) : set.add(id), store.set(k, JSON.stringify([...set]))) };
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
    // The browser's own words for "no answer" ("Load failed") say nothing useful.
    const res = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined).catch(() => {
      throw new Error(away() ? "Can't reach your Mac." : "Harmonia isn't answering.");
    });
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
  /** The chat list's second line: who said what last, or who's typing right now. */
  function previewHtml(c) {
    const typing = Object.keys(S.activity[c.id] || {}).map(byId).filter(Boolean);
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
      // Channels you're working in show their last message under the name; the rest are one line. Typing never changes a
      // row's height (rows below would jump): a two-line row shows it in its second line, a one-line row in place of the time.
      // On a phone the list is the home screen, and every row has two lines.
      const tall = PHONE.matches || c.status === "inProgress" || c.status === "waiting";
      const typing = !tall && Object.keys(S.activity[c.id] || {}).length;
      const task = c.task ? ` <span class="badge mono" title="ClickUp ${esc(c.task.id)}">${esc(c.task.id)}</span>` : "";
      const name = tall
        ? `<span class="two"><span class="nm"><span>${esc(c.name)}</span>${task}</span><span class="sub">${previewHtml(c)}</span></span>`
        : `<span class="lbl">${esc(c.name)}</span>${task}`;
      return `<li><button data-ch="${c.id}" class="row ${tall ? "tall" : ""} ${active ? "active" : ""} ${n ? "has-unread" : ""} ${c.status === "archived" ? "archived" : ""}" style="--c:${chColor(c)}" aria-haspopup="menu">
        ${ic(archived ? "archive" : "hash", "sm hash")}${name}<span class="meta ${typing ? "busy" : ""}">${typing ? "typing…" : last && !n ? listTime(last.ts) : ""}</span>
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
    const busy = new Set([
      ...S.sessions.filter((x) => x.busyIn).map((x) => x.agentId),
      ...S.channels.flatMap((c) => (c.jobs || []).filter((j) => j.status === "running").map((j) => j.agentId)),
    ]);
    // Each teammate is a DM: click to write to them alone. Their settings are in the row's menu and the DM's header.
    $("people").innerHTML = mates
      .map((t) => {
        const c = dmWith(t.id);
        const n = (c && S.unread[c.id]) || 0;
        const last = c && S.previews[c.id];
        const typing = c && Object.keys(S.activity[c.id] || {}).length;
        const active = (S.view === "channel" && c && c.id === S.current) || S.view === t.id;
        const meta = typing ? "typing…" : busy.has(t.id) ? "in a job" : last && !n ? listTime(last.ts) : "";
        return `<li><button class="row person ${active ? "active" : ""} ${n ? "has-unread" : ""}" style="--c:${t.color}" data-person="${t.id}" title="Message ${esc(t.name)} (${esc(t.role)})" aria-haspopup="menu">
          <span class="avatar xs">${t.avatar}<span class="presence ${busy.has(t.id) || typing ? "busy" : ""}"></span></span>${PHONE.matches
            ? `<span class="two"><span class="nm"><span>${esc(t.name)}</span></span><span class="sub">${last && last.text ? previewHtml(c) : esc(t.role)}</span></span>`
            : `<span class="lbl">${esc(t.name)}</span>`}
          <span class="meta ${busy.has(t.id) || typing ? "busy" : ""}">${meta}</span>${c && muted.has(c.id) ? `<span class="flag" title="Muted">${ic("bell-off", "xs")}</span>` : ""}${n ? `<span class="unread ${c && muted.has(c.id) ? "muted" : ""}">${n}</span>` : ""}</button></li>`;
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

  // ---------- Claude CLI sign-in ----------
  function renderCli() {
    const c = S.cli;
    const out = !!c && !c.loggedIn;
    $("cli-banner").hidden = !out;
    $("cli-banner").innerHTML = out ? `<span><span class="dot bad" aria-hidden="true"></span>Claude Code is signed out${away() ? " on your Mac. Sign in there." : ""}</span><button type="button" class="btn outline sm" data-cli-login data-mac-only>Quick login</button>` : "";
    if (!c || out) return ($("cli").innerHTML = "");
    const until = c.expiresAt ? new Date(c.expiresAt).toLocaleDateString([], { day: "numeric", month: "short" }) : "";
    $("cli").innerHTML = away() ? "" : `<span title="Claude CLI signed in${until ? ` until ${until}` : ""}">CLI signed in</span>
          <button type="button" class="cli-btn relogin" data-cli-login title="Sign in again">Re-login</button>`;
  }
  let loginPoll;
  async function refreshCli(fresh) {
    try {
      S.cli = await api(`/api/cli-auth${fresh ? "?fresh" : ""}`);
    } catch {
      S.cli = away() ? null : { loggedIn: false }; // from a phone, no answer says nothing about the sign-in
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
      if (m.kind === "status") body = `<div class="text status-update" dir="${textDir(m.text)}">${window.renderMarkdown(m.text, { people: S.people })}</div>`;
      if (m.kind === "error") {
        const fix = AUTH_ERROR.test(m.text) && !/thinking|signature/i.test(m.text) ? `<button class="btn default sm" data-cli-login data-mac-only>Quick login to Claude CLI</button>` : "";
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
  /** Opens a file in its app, or shows it in the Finder. A phone has neither the Mac's apps nor its Finder: it gets the file. */
  const fileAction = (chId, id, action) => away() ? saveFile(chId, id) : api(`${fileUrl(chId, id)}/${action}`, {}).catch((err) => toast(err.message));

  function saveFile(chId, id) {
    const a = document.createElement("a");
    a.href = fileUrl(chId, id);
    a.download = (S.msgs[chId] || []).flatMap((m) => (m.meta && m.meta.files) || []).find((f) => f.id === id)?.name || "";
    document.body.append(a);
    a.click();
    a.remove();
  }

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
      else if (u.state === "idle") toast(u.detail ? `${u.detail} (running ${u.version ? `version ${u.version}` : short(u.current)})` : `Harmonia is up to date (${u.version ? `version ${u.version}` : short(u.current)}).`);
      else if (u.state === "failed") toast(`Couldn't check for updates: ${u.detail}`);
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
    const bar = $("reply-bar");
    bar.hidden = !replyTo;
    if (!replyTo) return;
    const t = byId(replyTo.author);
    bar.innerHTML = `${ic("reply", "sm")}<span class="rb-main"><span class="rb-label">Replying to <b>${esc(authorName(replyTo.author))}</b>${t ? ` <span class="rb-hint">· only ${esc(t.name)} is woken</span>` : ""}</span>
      <span class="rb-text" dir="${textDir(replyTo.text)}">${esc(snippet(replyTo.text))}</span></span>
      <button type="button" class="btn ghost icon sm rb-x" data-reply-cancel aria-label="Cancel the reply" title="Cancel (Esc)">${ic("x", "sm")}</button>`;
    input.focus();
  }
  const replyTextOf = (m) =>
    m.kind === "permission" ? `asks to use ${m.meta.permission.tool}` : m.kind === "tools" ? `asks for ${m.meta.toolRequest.tools.map((x) => x.name).join(", ")}` : m.text || filesLabel(m.meta && m.meta.files);

  function gotoMessage(id) {
    const el = document.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
    if (!el) return toast("That message isn't loaded.");
    el.scrollIntoView({ block: "center", behavior: "smooth" });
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
        ${j.report && !run ? `<details class="report"><summary>${ic("right", "sm")}Report</summary><div class="md text" dir="${textDir(j.report)}">${window.renderMarkdown(j.report, { people: S.people })}</div></details>` : ""}
      </div>
      <div class="job-f"><span class="grow">${when}</span>
        <button class="btn outline sm" data-transcript="${j.id}" data-ch="${ch.id}" title="What this job said and ran, live">${ic("panel", "sm")}Transcript</button>
        <button class="btn outline sm" data-mac-only data-open-job="${j.id}" data-ch="${ch.id}" ${run ? `disabled title="${OPEN_WHEN_DONE}"` : ""}>${ic("ext", "sm")}Open in Claude</button>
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
      const open = el.querySelector("details[open]");
      el.outerHTML = jobCard(currentChannel(), jobId);
      if (open) document.querySelector(`.job[data-job="${jobId}"] details`)?.setAttribute("open", "");
    });
    if (atEnd) toBottom();
    else thread.scrollTop = top;
  }

  function dayDivider(m, prev) {
    return !prev || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString() ? `<div class="day"><span>${fmtDay(m.ts)}</span></div>` : "";
  }

  /** Folds long messages behind "Show more". Measured again when the window changes size (`all`). */
  function clampLong(root, all = false) {
    root.querySelectorAll(all ? ".text[data-checked]" : ".text:not([data-checked])").forEach((el) => {
      el.dataset.checked = "1";
      let b = el.nextElementSibling && el.nextElementSibling.classList.contains("more") ? el.nextElementSibling : null;
      if (b && b.textContent === "Show less") return; // opened by you: leave it
      el.classList.remove("clamped");
      if (el.scrollHeight <= 420) return b && b.remove();
      el.classList.add("clamped");
      if (b) return;
      b = document.createElement("button");
      b.className = "more";
      b.textContent = "Show more";
      b.onclick = () => {
        const open = el.classList.toggle("clamped");
        b.textContent = open ? "Show more" : "Show less";
      };
      el.after(b);
    });
  }
  let reclampTimer;
  window.addEventListener("resize", () => {
    clearTimeout(reclampTimer);
    reclampTimer = setTimeout(() => clampLong($("messages"), true), 200);
  });

  const nearBottom = () => {
    const el = $("messages");
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };
  let stuck = true; // the view is at the bottom: a picture that loads keeps it there
  const toBottom = () => {
    stuck = true;
    $("messages").scrollTop = $("messages").scrollHeight;
  };
  $("messages").addEventListener("scroll", () => (stuck = nearBottom()), { passive: true });
  $("messages").addEventListener("load", (e) => e.target.tagName === "IMG" && stuck && toBottom(), true);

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

  function renderMessages() {
    const list = displayOrder(S.msgs[S.current] || []);
    const el = $("messages");
    if (!list.length) {
      const t = dmMate(currentChannel());
      el.innerHTML = t
        ? `<div class="empty"><div class="big">${t.avatar}</div>
        <div>This is the start of your DM with <b>${esc(t.name)}</b>. Only ${esc(t.name)} reads it, and only ${esc(t.name)} answers.</div></div>`
        : `<div class="empty"><div class="big">${S.roster.map((t) => t.avatar).join("")}</div>
        <div>This is the start of <b>#${esc(currentChannel().name)}</b>. Say hi, or @mention someone to give them a job.</div></div>`;
      return;
    }
    el.innerHTML = list.map((m, i) => dayDivider(m, list[i - 1]) + msgHtml(m, list[i - 1])).join("");
    renderStack();
    clampLong(el);
    renderTicks();
    toBottom();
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
    // A turn's text that goes above its cards (displayOrder): draw the list again, at the bottom if you were there.
    if (displayOrder(list.slice(-4)).at(-1) !== m) {
      const top = $("messages").scrollTop;
      renderMessages();
      if (!stick) $("messages").scrollTop = top;
      return;
    }
    $("messages").insertAdjacentHTML("beforeend", dayDivider(m, prev) + msgHtml(m, prev));
    renderStack();
    clampLong($("messages"));
    renderTicks();
    if (stick) toBottom();
  }

  // ---------- Context menus (right-click, or the ⌄ / ⋮ buttons) ----------
  // items: { label, icon, run, danger, checked, disabled } | { sep: true } | { head: "…" } | { emojis: [...], run(emoji) } | { info: "…" }
  const menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.setAttribute("role", "menu");
  menuEl.hidden = true;
  // On a phone a menu is a sheet at the bottom, and this lies under it: a tap outside closes the menu and nothing else.
  const menuBack = document.createElement("div");
  menuBack.className = "menu-back";
  menuBack.addEventListener("click", () => closeMenu(false));
  document.body.append(menuBack, menuEl);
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
  document.addEventListener("mousedown", (e) => !menuEl.contains(e.target) && e.target !== menuBack && closeMenu(false), true);
  window.addEventListener("blur", () => closeMenu(false));
  window.addEventListener("resize", () => closeMenu(false));
  document.addEventListener("scroll", (e) => e.target !== menuEl && closeMenu(false), true); // a long menu scrolls itself
  const atButton = (b) => {
    const r = b.getBoundingClientRect();
    return { x: r.left, y: r.bottom + 4 };
  };
  /** The clipboard API exists only on localhost and https, and a phone gets the page from the Mac over plain http. */
  async function copyText(text) {
    if (navigator.clipboard) return navigator.clipboard.writeText(text);
    const t = document.createElement("textarea");
    t.value = text;
    t.readOnly = true; // no keyboard
    t.className = "copy-from";
    document.body.append(t);
    t.select();
    t.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    t.remove();
    if (!ok) throw new Error("Couldn't copy.");
  }
  const copy = (text, what) => copyText(text).then(() => toast(`${what} copied.`), () => toast("Couldn't copy."));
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
      m.text && TOUCH.matches && { label: "Select text", icon: "text", run: () => selectText(m.id) },
      files.length && { sep: true },
      files.length === 1 && { label: `Open ${files[0].name}`, icon: "ext", run: () => fileAction(ch.id, files[0].id, "open") },
      ...(away() ? [] : files).map((f) => ({ label: files.length === 1 ? "Show in Finder" : `Show ${f.name} in Finder`, icon: "folder", run: () => fileAction(ch.id, f.id, "reveal") })),
      files.length && { sep: true },
      m.meta?.replyTo && { label: "Show the quoted message", icon: "up", run: () => gotoMessage(m.meta.replyTo.id) },
      m.kind === "error" && t && !m.meta?.retried && !archived && { label: "Try again", icon: "refresh", run: () => api(`/api/channels/${S.current}/retry`, { messageId: m.id }).catch((err) => toast(err.message)) },
      job && { sep: true },
      job && { label: `Transcript of ${job.id}`, icon: "panel", run: () => openTranscript(ch.id, job.id) },
      job && !away() && { label: `Open ${job.id} in Claude`, icon: "ext", disabled: job.status === "running", run: () => openJobSession(ch.id, job.id) },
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
    // The Mac's folder is no use on a phone.
    const folder = away() ? [] : [
      { label: "Open the folder in Finder", icon: "folder", run: () => api(`/api/channels/${c.id}/open-folder`, {}).catch((err) => toast(err.message)) },
      { label: "Copy the folder path", icon: "copy", run: () => copy(c.cwd, "Path") },
    ];
    // A phone's header has no room for every button, so its menu has them too.
    const here = PHONE.matches && S.view === "channel" && c.id === S.current;
    const waiting = here && (S.msgs[c.id] || []).filter(isWaiting).length;
    const panels = here ? [
      { label: `Waiting on you${waiting ? ` (${waiting})` : ""}`, icon: "shield", run: () => $("toggle-asks").click() }, // the header's button, which phones hide when nothing waits
      { label: "Sessions and jobs", icon: "panel", run: () => setSessionsOpen(true) },
      { sep: true },
    ] : [];
    if (c.dm) return [
      ...panels,
      t && { label: `${t.name}'s settings and memory`, icon: "sliders", run: () => openAgent(t.id) },
      { label: muted.has(c.id) ? "Unmute notifications" : "Mute notifications", icon: muted.has(c.id) ? "bell" : "bell-off", run: () => toggleMuted(c.id) },
      folder.length && { sep: true },
      ...folder,
    ];
    const st = (id, label) => ({ label, checked: (c.status || "") === id, run: () => setStatus(c, id) });
    // The mark is on the channel's own choice, or on the machine's default when it has none.
    const pm = (id, label) => ({ label, checked: (c.permissionMode || S.defaultPermissionMode) === id, run: () => setPermissionMode(c, id) });
    const n = S.unread[c.id] || 0;
    return [
      ...panels,
      !here && { label: "Open", icon: "msg", run: () => openChannel(c.id) },
      markItem(c.id, n),
      { label: pinned.has(c.id) ? "Unpin" : "Pin to the top", icon: "pin", run: () => (pinned.toggle(c.id), renderSidebar()) },
      { label: muted.has(c.id) ? "Unmute notifications" : "Mute notifications", icon: muted.has(c.id) ? "bell" : "bell-off", run: () => toggleMuted(c.id) },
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
      c.task && { label: `Open ${c.task.id} in ${away() ? "ClickUp" : "Chrome"}`, icon: "ext", run: () => openTask(c) },
      { label: c.task ? "Change the ClickUp task…" : "Add a ClickUp task…", icon: "tag", run: () => editTask(c) },
      ...folder,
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
      dm && markItem(dm.id, n),
      dm && { label: muted.has(dm.id) ? "Unmute notifications" : "Mute notifications", icon: muted.has(dm.id) ? "bell" : "bell-off", run: () => toggleMuted(dm.id) },
      { sep: true },
      { label: "Settings and memory", icon: "sliders", run: () => openAgent(t.id) },
      !away() && { label: "Open the chat session in Claude", icon: "ext", disabled: !sid, run: () => openAgentSession(t.id) },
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
  // Phones have no hover and no right-click: a long press on a message, a channel or a teammate opens its menu.
  let press; // { timer, x, y, opened } while a finger is down
  const endPress = () => (clearTimeout(press?.timer), (press = undefined));
  function longPress(root, selector) {
    root.addEventListener("touchstart", (e) => {
      endPress();
      const on = e.target.closest(selector);
      // Links keep the system's menu, and a card's buttons are for tapping. A picture or a file is part of its message.
      if (!on || e.touches.length > 1 || e.target.closest("a, .btn, .cli-btn, textarea, input, summary, .selecting")) return;
      const { clientX: x, clientY: y } = e.touches[0];
      const mine = (press = { x, y });
      mine.timer = setTimeout(() => {
        const found = menuFor(on);
        if (!found || !menuEl.hidden) return;
        mine.opened = true;
        openMenu(found[0], { x, y }, found[1]);
      }, 450);
    }, { passive: true });
    // A finger is never quite still: only a real move is a scroll.
    root.addEventListener("touchmove", (e) => press && Math.hypot(e.touches[0].clientX - press.x, e.touches[0].clientY - press.y) > 10 && endPress(), { passive: true });
    root.addEventListener("touchend", (e) => {
      if (press?.opened) e.preventDefault(); // no click after it: that would close the menu, or open what was pressed
      endPress();
    });
    root.addEventListener("touchcancel", endPress, { passive: true });
  }
  longPress($("messages"), ".bubble");
  longPress($("channels"), "[data-ch]");
  longPress($("people"), "[data-person]");
  /** Text in a bubble can't be selected by touch (a press opens the menu) until you ask for it. */
  function selectText(id) {
    const bubble = document.querySelector(`.msg[data-id="${CSS.escape(id)}"] .bubble`);
    if (!bubble) return;
    bubble.classList.add("selecting");
    getSelection().selectAllChildren(bubble.querySelector(".text:not(.reply-quote .text)") || bubble);
    const done = (e) => {
      if (bubble.contains(e.target)) return;
      document.removeEventListener("pointerdown", done, true);
      bubble.classList.remove("selecting");
      getSelection().removeAllRanges();
    };
    document.addEventListener("pointerdown", done, true);
  }
  // ⌘K: the channel search.
  document.addEventListener("keydown", async (e) => {
    if (e.key === "k" && (e.metaKey || e.ctrlKey) && !e.altKey) {
      e.preventDefault();
      if (PHONE.matches && S.view !== "list" && !(await goHome())) return;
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
    if (e.target.closest("[data-load-again]")) return openChannel(S.current);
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
      return api(`/api/channels/${S.current}/retry`, { messageId: r.dataset.retry }).catch((err) => toast(err.message));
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
    return `<li><button class="sess" style="--c:${t.color}" data-open-session="${s.agentId}" ${s.sessionId && !away() ? `title="Open ${esc(t.name)}'s session in the Claude app"` : "disabled"}>
      <span class="avatar sm">${t.avatar}${s.busyIn ? `<span class="presence busy"></span>` : ""}</span>
      <span class="two"><b><span>${esc(t.name)}</span>${s.busyIn ? `<span class="dot pulse"></span>` : ""}</b>
        <span class="sub">${status}${waiting}</span>${stats}</span>
      ${s.sessionId && !away() ? ic("ext", "xs") : ""}
    </button></li>`;
  }

  function jobRow(j, ch) {
    const t = byId(j.agentId);
    if (!t) return "";
    const [label] = STATUS[j.status] || [j.status];
    const status = j.status === "running"
      ? `<span class="live">${esc(j.activity || "starting")}</span>`
      : `<span>${label.toLowerCase()} · ${ago(j.endedAt || j.startedAt)}</span>`;
    // On a phone the row itself opens the transcript (there is no Claude app to open), so it needs no second button.
    return `<li class="sess-li">${away() ? "" : `<button class="btn ghost icon sm sess-tx" data-transcript="${j.id}" data-ch="${ch.id}" title="Transcript of ${esc(j.id)}" aria-label="Transcript of ${esc(j.id)}">${ic("panel", "xs")}</button>`}<button class="sess" style="--c:${t.color}" data-open-job="${j.id}" data-ch="${ch.id}" title="${away() ? "What it said and ran" : j.status === "running" ? OPEN_WHEN_DONE : "Open in the Claude app"}">
      <span class="avatar sm">${t.avatar}</span>
      <span class="two"><b><span>${j.kind === "chat" ? esc(chLabel(ch)) : esc(j.title)}</span></b>
        <span class="sub">${j.kind === "job" ? `<span class="badge mono">${esc(j.id)}</span>` : "<span>chat</span>"} · ${esc(t.name)} · ${status}</span></span>
      ${ic(away() ? "right" : "ext", "xs")}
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
      <p class="s-hint">Each teammate chats in every channel from one session in the TeamAgents project, and does the real work in job sessions. ${away() ? "Tap a job to read what it said and ran." : "Click one to open it in the Claude app; a running job opens once it ends."}</p>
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
    if (o && away()) return void (S.view === "channel" ? Promise.resolve() : openChannel(o.dataset.ch)).then(() => S.view === "channel" && openTranscript(o.dataset.ch, o.dataset.openJob));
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
    tx = { ch, job, view: window.mountTranscript($("transcript"), { ch, job, onClose: closeTranscript, onPopout: away() ? undefined : () => window.open(url, "_blank", "noopener") }) };
  }
  function closeTranscript() {
    if (!tx) return;
    tx.view.destroy();
    tx = undefined;
    $("transcript").hidden = true;
    $("app").classList.remove("transcript-open");
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && tx && !e.defaultPrevented && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) closeTranscript();
  });

  function setSessionsOpen(open, remember = true) {
    $("app").classList.toggle("sessions-closed", !open);
    $("toggle-sessions").setAttribute("aria-pressed", String(open));
    if (remember && !PHONE.matches) store.set("harmonia:sessions", open ? "1" : "0"); // on a phone it covers the chat: never reopened by itself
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
    if (remember && !PHONE.matches) store.set("harmonia:asks", open ? "1" : "0");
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
  /** × on either panel, and Esc, close the side panel: Waiting on you doesn't fall back to Sessions. */
  function closePanels() {
    if (!$("asks").hidden) setAsksOpen(false);
    setSessionsOpen(false);
  }
  // Esc closes the side panel, unless something nearer uses it (a menu, a dialog, a field, the composer's pop-up or reply).
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || S.view !== "channel" || !menuEl.hidden || document.querySelector("dialog[open]")) return;
    if (e.target.closest("input, select, textarea, [contenteditable]") && e.target !== $("input")) return;
    if ($("asks").hidden && $("app").classList.contains("sessions-closed")) return;
    closePanels();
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
    if (id && enterSends(e)) {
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
      // On a narrow screen the panel lies over the chat.
      if (matchMedia("(max-width: 1100px)").matches) setAsksOpen(false);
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

  let pageFrom = "list"; // what was in front when a page (a teammate, Slack, usage, setup) opened: Back returns to it
  function showView(view) {
    if (view !== "channel") closeTranscript();
    if (view !== "channel" && (S.view === "channel" || S.view === "list")) pageFrom = S.view;
    S.view = view;
    $("channel-view").hidden = view !== "channel";
    $("agent-view").hidden = view === "channel" || view === "slack" || view === "usage" || view === "setup" || view === "phones";
    $("slack-view").hidden = view !== "slack";
    $("usage-view").hidden = view !== "usage";
    $("setup-view").hidden = view !== "setup";
    $("phones-view").hidden = view !== "phones";
    $("phones-status").setAttribute("aria-current", view === "phones" ? "page" : "false");
    $("setup-link").setAttribute("aria-current", view === "setup" ? "page" : "false");
    $("app").classList.remove("nav-open");
    renderSidebar();
    renderSlackStatus();
  }

  /** A phone's home screen: the channel list, in front of everything. False if you chose to stay on a page with edits. */
  async function goHome() {
    if (!(await canLeave())) return false;
    closeTranscript();
    document.activeElement?.blur(); // the keyboard goes with the composer
    S.view = "list";
    $("app").classList.add("nav-open");
    renderSidebar();
    renderSlackStatus();
    return true;
  }
  /** Back, one step: a panel over the chat, then the chat or a page, then the list. */
  function goBack() {
    if (S.view !== "channel") return pageFrom === "channel" ? openChannel(S.current) : goHome();
    if (tx) return closeTranscript();
    if (!$("asks").hidden || !$("app").classList.contains("sessions-closed")) return closePanels();
    return goHome();
  }
  document.addEventListener("click", (e) => e.target.closest("[data-menu]") && goBack()); // every page's back button

  // Swiping in from the left edge goes back, as in any iPhone app. The chat follows the finger, with the list behind it.
  {
    const edge = $("edge"), app = $("app");
    let from;
    edge.addEventListener("touchstart", (e) => {
      const t = e.touches[0];
      from = e.touches.length === 1 && { x: t.clientX, at: e.timeStamp, dx: 0, home: S.view !== "channel" ? pageFrom === "list" : !tx && $("asks").hidden && app.classList.contains("sessions-closed") };
    }, { passive: true });
    edge.addEventListener("touchmove", (e) => {
      if (!from) return;
      e.preventDefault();
      from.dx = Math.max(0, e.touches[0].clientX - from.x);
      if (!from.home) return;
      app.classList.add("dragging");
      app.style.setProperty("--drag", `${from.dx}px`);
    });
    const end = (e) => {
      const go = from && e.type === "touchend" && (from.dx > innerWidth / 3 || (from.dx > 40 && from.dx / (e.timeStamp - from.at) > 0.4));
      from = undefined;
      app.classList.remove("dragging");
      if (go) goBack();
    };
    edge.addEventListener("touchend", end);
    edge.addEventListener("touchcancel", end);
  }

  // The window went from a phone's size to a wider one, or back (an iPad's split view, a turned phone, the Mac's window).
  PHONE.addEventListener("change", () => {
    if (!S.current) return;
    if (PHONE.matches) (setSessionsOpen(false, false), setAsksOpen(false, false));
    else {
      restorePanels();
      if (S.view === "list") return openChannel(S.current);
    }
    renderSidebar();
  });
  /** Your last choice wins; with none, sessions open when there's room for them beside the chat. */
  function restorePanels() {
    const saved = store.get("harmonia:sessions");
    setSessionsOpen(!PHONE.matches && (saved ? saved === "1" : innerWidth > 1100), false);
    setAsksOpen(!PHONE.matches && store.get("harmonia:asks") === "1", false);
  }

  /** A channel's messages, fetched the first time you open it. What arrives meanwhile is added to them. */
  const loads = {}; // channelId → { late: what came in while it loads, done: the fetch }
  function loadMessages(id) {
    if (S.msgs[id]) return Promise.resolve();
    if (loads[id]) return loads[id].done;
    const late = [];
    const done = api(`/api/channels/${id}/messages`)
      .then((list) => {
        for (const m of late) {
          const i = list.findIndex((x) => x.id === m.id);
          if (i >= 0) list[i] = m;
          else list.push(m);
        }
        S.msgs[id] = list;
      })
      .finally(() => delete loads[id]);
    loads[id] = { late, done };
    return done;
  }

  async function openChannel(id) {
    if (!(await canLeave())) return;
    // From a notification: a channel made while the page was out of touch.
    if (!S.channels.some((c) => c.id === id)) {
      await api("/api/state").then(applyState, (err) => toast(err.message));
      if (!S.channels.some((c) => c.id === id)) return toast("That channel isn't here any more.");
    }
    if (S.current !== id && replyTo) setReply(null);
    if (tx && tx.ch !== id) closeTranscript();
    if (PHONE.matches) (setSessionsOpen(false), setAsksOpen(false)); // they'd cover the chat
    S.current = id;
    S.unread[id] = 0;
    saveUnread();
    store.set("harmonia:channel", id);
    showView("channel");
    const c = currentChannel();
    $("input").placeholder = `Message ${chLabel(c)}`;
    renderSubtitle();
    renderStatus();
    renderTask();
    renderAttachBar();
    if (!S.msgs[id]) {
      // A phone may wait a moment for the Mac: show that, not the channel you came from.
      if (PHONE.matches) ($("messages").innerHTML = `<div class="empty loading"><span class="dots"><i></i><i></i><i></i></span></div>`, ($("typing").innerHTML = ""));
      try {
        await loadMessages(id);
      } catch (err) {
        if (S.current === id && S.view === "channel") $("messages").innerHTML = `<div class="empty">${esc(err.message)}<button type="button" class="btn outline sm" data-load-again>Try again</button></div>`;
        return;
      }
      if (S.current !== id) return; // you've moved on meanwhile
    }
    tellSeen(id);
    renderSidebar();
    renderMessages();
    renderTyping();
    renderSessions();
    renderAsks();
    updateTitle();
    autosize();
    if (!TOUCH.matches) $("input").focus(); // by touch that would bring up the keyboard, over what you came to read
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
    // On a phone the task opens there: in the ClickUp app, or the browser.
    if (away()) return void window.open(c.task.url || `https://app.clickup.com/t/${c.task.id}`, "_blank", "noopener");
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
    el.innerHTML = `${t ? `<span>${esc(t.role)}</span>${away() ? "" : "·"}` : ""}${away() ? "" : `${ic("folder", "xs")}<span>${esc(c.cwd.replace(/^\/Users\/[^/]+/, "~"))}</span>`}${link ? `<span>· linked to ${esc(where)}</span>` : ""}${permissionHtml(c)}`;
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
      tellSeen(S.current);
      unreadChanged();
    }
  }
  const marked = new Set(); // channels you marked as unread yourself: a count from the Mac doesn't take the mark off
  const markItem = (id, n) =>
    n
      ? { label: "Mark as read", icon: "check", run: () => ((S.unread[id] = 0), marked.delete(id), tellSeen(id), unreadChanged()) }
      : { label: "Mark as unread", icon: "circle", run: () => ((S.unread[id] = 1), marked.add(id), unreadChanged()) };

  // ---------- What the Mac keeps for a paired phone (phones.ts) ----------
  // Its pushes, the app's badge and the widgets follow what you've read and chosen here. Nothing depends on the answer.
  const tell = (path, body) => S.device && api(path, body).catch(() => {});
  const toldSeen = {}; // channelId → the last ts sent
  function tellSeen(id) {
    marked.delete(id);
    const ts = Math.max((S.msgs[id] || []).at(-1)?.ts || 0, S.previews[id]?.ts || 0);
    if (!ts || toldSeen[id] === ts) return;
    if (tell("/api/mobile/seen", { channelId: id, ts })) toldSeen[id] = ts;
  }
  const tellPrefs = () => tell("/api/mobile/prefs", { notify: $("notify-level").value, muted: muted.list() });
  $("notify-level").addEventListener("change", tellPrefs);
  function toggleMuted(id) {
    muted.toggle(id);
    renderSidebar();
    updateTitle();
    tellPrefs();
  }
  /** What came in while this phone wasn't connected: the page only counts what it sees arrive, the Mac counts it all. */
  async function countUnread() {
    const r = S.device && (await api("/api/mobile/summary").catch(() => null));
    if (!r || !Array.isArray(r.channels)) return;
    for (const c of r.channels) S.unread[c.id] = window.Notifications.lookingAt(c.id) ? 0 : c.unread || (marked.has(c.id) ? 1 : 0);
    unreadChanged();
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
  // Pairing an iPhone with this Mac (phones-page.js).
  async function openPhones() {
    if (!(await canLeave())) return;
    showView("phones");
    window.PhonesPage.render();
  }
  $("phones-status").addEventListener("click", openPhones);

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
    $("back-count").textContent = n || ""; // next to a phone's back button
  }

  // ---------- Composer ----------
  const input = $("input");
  const pop = $("mention-pop");
  let popItems = [], popSel = 0;

  function autosize() {
    input.style.height = "auto";
    // Over a phone's keyboard there isn't room for a tall one and the chat.
    input.style.height = Math.min(input.scrollHeight, PHONE.matches ? Math.max(64, $("app").clientHeight * 0.3) : 220) + "px";
    $("send").disabled = !input.value.trim() && !pendingOf().length;
  }

  /** Enter sends and Shift+Enter adds a line. A phone's keyboard has no Shift+Enter: its Return adds a line, the button sends. */
  const enterSends = (e) => e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && (!TOUCH.matches || e.metaKey || e.ctrlKey);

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

  input.addEventListener("input", (e) => {
    composerLists.onInput(e, input);
    autosize();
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
    if (enterSends(e)) {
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
        if (!input.value) input.value = text;
        autosize();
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
      if (re) setReply(S.msgs[chId]?.find((x) => x.id === re.id) || null);
      if (!input.value) input.value = text;
      pending[chId] = [...ready, ...pendingOf(chId)];
      renderAttachBar();
      toast(away() ? `Not sent. ${err.message}` : err.message);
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
    if (!TOUCH.matches) input.focus();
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
      return TOUCH.matches ? undefined : input.focus();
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
    $("new-channel-slug").textContent = name && channelSlug(name) !== name ? `Will be created as #${channelSlug(name)}` : "";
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
      $("new-channel-error").textContent = err.message;
      // Point at the field that's wrong.
      const field = /folder/i.test(err.message) ? $("new-channel-cwd") : $("new-channel-name");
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
    if (e.type === "message") {
      // A channel you haven't opened yet gets this message with the rest, when you open it: a list with only the newest
      // would pass for the whole conversation.
      const list = S.msgs[e.channelId];
      if (list?.some((m) => m.id === e.message.id)) return;
      list?.push(e.message);
      loads[e.channelId]?.late.push(e.message);
      const m = e.message;
      if (m.kind !== "status") S.previews[e.channelId] = m;
      const here = list && e.channelId === S.current && S.view === "channel";
      if (here) {
        appendMessage(m);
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
      } else if (window.Notifications.lookingAt(e.channelId)) tellSeen(e.channelId);
      renderSidebar();
      window.Notifications.notify(e.channelId, m);
    } else if (e.type === "update") {
      const list = S.msgs[e.channelId] || [];
      const i = list.findIndex((m) => m.id === e.message.id);
      if (i >= 0) list[i] = e.message;
      loads[e.channelId]?.late.push(e.message);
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
      const was = !!a[e.agentId];
      if (e.status) a[e.agentId] = e.status;
      else delete a[e.agentId];
      if (e.channelId === S.current) renderTyping();
      if (was !== !!e.status) renderSidebar(); // "Elliot is typing…" in the chat list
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
    } else if (e.type === "phones") {
      window.PhonesPage.update(e.phones);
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
    if (document.hidden) wentAway();
    else cameBack();
    if (!document.hidden && S.current) {
      seen();
      refreshCli();
      window.PlanUsage.refresh();
    }
  });

  // The page gets everything over one WebSocket. When it drops (Harmonia restarted, the phone slept, the Mac is out of
  // reach) the page says so, tries again by itself, and then reads what it missed. What you were doing stays: the page
  // in front, what you're typing, your place in the chat.
  let ws, retryTimer;
  let retry = 0; // failed tries in a row
  let booted = false;
  let bootDone;
  const ready = new Promise((r) => (bootDone = r));
  let queue = null; // events that arrive while the state is being fetched: applied on top of it, in order
  const flush = () => {
    const events = queue || [];
    queue = null;
    events.forEach(onEvent);
  };

  let booting;
  const bootOnce = () => (booting ||= boot().finally(() => (booting = undefined)));
  function connect() {
    clearTimeout(retryTimer);
    const sock = (ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`));
    queue = []; // from the first event on: the state is read after the socket is open, so nothing falls in between
    sock.onmessage = (ev) => {
      if (sock !== ws) return;
      const e = JSON.parse(ev.data);
      queue ? queue.push(e) : onEvent(e);
    };
    sock.onopen = async () => {
      tellActive(true);
      try {
        await booting?.catch(() => {});
        await (booted ? catchUp() : bootOnce());
      } catch {
        return sock.close(); // the state didn't come: the same as no connection
      }
      if (sock !== ws) return;
      flush();
      retry = 0;
      connected();
      countUnread();
    };
    // An address that doesn't answer at all can keep a socket waiting for a minute or more.
    setTimeout(() => sock.readyState === WebSocket.CONNECTING && sock.close(), 10_000);
    sock.onclose = () => {
      if (sock !== ws) return;
      lost();
      if (!booted) bootOnce().catch(() => {}); // no live updates yet, but what's there can show
      retryTimer = setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
    };
  }
  /** Now, not at the next try: the old socket is dropped, whatever it thinks its state is. */
  function reconnect() {
    ws.onclose = null;
    ws.close();
    retry = 0;
    connect();
  }

  let downAt = 0, downTimer;
  function connected() {
    downAt = 0;
    clearTimeout(downTimer);
    $("offline").hidden = true;
  }
  function lost() {
    downAt ||= Date.now();
    clearTimeout(downTimer);
    // A moment's grace: coming back to the app, or a restart after an update, takes a second.
    downTimer = setTimeout(sayLost, Math.max(0, downAt + 1500 - Date.now()));
  }
  function sayLost() {
    const long = away() && Date.now() - downAt > 12_000;
    $("offline").hidden = false;
    $("offline").innerHTML = `<span class="dot wait" aria-hidden="true"></span><span>${away() ? "Can't reach your Mac. Trying again…" : "Harmonia isn't answering. Trying again…"}${
      long ? `<small>Is it awake, with Harmonia open? Is this phone on the same Wi-Fi, or on Tailscale?</small>` : ""}</span>`;
    if (!away()) return;
    if (!long) downTimer = setTimeout(sayLost, 12_500 - (Date.now() - downAt));
    // The Mac may well answer, only not to this phone any more.
    fetch("/api/state").then((r) => {
      if (r.status !== 401 || !downAt) return;
      clearTimeout(downTimer);
      $("offline").innerHTML = `<span>This phone isn't paired with your Mac any more.</span>${NATIVE ? `<button type="button" class="btn outline sm" data-native-settings>Settings</button>` : ""}`;
    }, () => {});
  }
  $("offline").addEventListener("click", (e) => (e.target.closest("[data-native-settings]") ? nativeSettings() : reconnect()));
  window.addEventListener("online", () => ws?.readyState !== WebSocket.OPEN && ws && reconnect());

  // A phone that slept comes back with a socket that may be dead without knowing it, so after a while away it starts a
  // new one instead of trusting it. The Mac's own page keeps its socket.
  let awaySince = 0;
  const wentAway = () => (awaySince ||= Date.now());
  function cameBack() {
    const slept = awaySince ? Date.now() - awaySince : 0;
    awaySince = 0;
    if (ws && away() && (ws.readyState !== WebSocket.OPEN || slept > 20_000)) reconnect();
  }

  // Whether someone is looking at this page. The Mac asks so it knows if a phone still needs a push: a suspended phone's
  // socket can stay open for a while. The iOS app says it (TeamApp.active); a browser is judged as lookingAt does.
  let shellSays, told;
  const isActive = () => shellSays ?? (!document.hidden && document.hasFocus() && window.__teamAppActive !== false);
  function tellActive(always) {
    const on = isActive();
    if (ws?.readyState !== WebSocket.OPEN || (on === told && !always)) return;
    ws.send(JSON.stringify({ type: "active", on }));
    told = on;
  }
  function active(on) {
    shellSays = !!on;
    if (on) cameBack();
    else wentAway();
    tellActive(true);
  }
  for (const [target, ev] of [[document, "visibilitychange"], [window, "focus"], [window, "blur"]]) target.addEventListener(ev, () => setTimeout(tellActive, 0));

  /** After a reconnect: the state again, and the open channel's messages. */
  async function catchUp() {
    const st = await api("/api/state");
    const id = S.current;
    const before = S.msgs[id];
    const list = before && st.channels.some((c) => c.id === id) ? await api(`/api/channels/${id}/messages`) : null;
    S.slack = null; // the server may have restarted with a lower rev (a clock that stepped back), so take its view whatever it is
    applyState(st);
    S.msgs = list ? { [id]: list } : {}; // the others load again when you open them
    if (list && S.view === "channel" && S.current === id) {
      renderSubtitle();
      renderStatus();
      renderTask();
      if (JSON.stringify(list) !== JSON.stringify(before)) {
        const top = $("messages").scrollTop, end = stuck;
        renderMessages();
        if (!end) $("messages").scrollTop = top;
        if (window.Notifications.lookingAt(id)) tellSeen(id);
      } else renderTicks();
      renderTyping();
      renderSessions();
      renderAsks();
    } else if (S.view === "channel") await openChannel(st.channels.some((c) => c.id === S.current) ? S.current : firstChannel());
    else if (S.view === "setup") window.SetupPage.refresh();
    else window.AgentPage.refreshSession?.();
    renderSidebar();
    updateTitle();
    refreshCli();
    if (!away()) window.PhonesPage.load();
  }
  const firstChannel = () => (S.channels.filter((c) => c.status !== "archived")[0] || S.channels[0]).id;

  function applyState(st) {
    S.device = st.device || null;
    markAway();
    S.user = st.user;
    $("me-name").textContent = S.user;
    $("me-av").textContent = (S.user || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    S.models = st.models;
    S.efforts = st.efforts;
    S.sessions = st.sessions;
    window.TEAM_TASK_BASE = st.clickupWorkspace ? `https://app.clickup.com/t/${st.clickupWorkspace}/` : "";
    window.TEAM_TASK_PREFIX = st.clickupTaskPrefix || "";
    S.defaultPermissionMode = st.defaultPermissionMode;
    $("task-input").placeholder = `${window.TEAM_TASK_PREFIX || "ABC"}-123`;
    S.usage = st.usage || null;
    renderUpdate(st.update);
    window.PlanUsage.render();
    S.chatModels = st.chatModels;
    S.chatEfforts = st.chatEfforts;
    S.channels = st.channels;
    S.previews = st.previews || {};
    S.defaultCwd = st.defaultCwd;
    setRoster(st.roster);
    setSlack(st.slack, st.slackLinks);
    S.senders = st.senders || [];
    renderSlackStatus();
    S.tunnel = st.tunnel;
    renderTunnelStatus();
    S.activity = {};
    for (const [cid, list] of Object.entries(st.activity)) S.activity[cid] = Object.fromEntries(list.map((a) => [a.agentId, a.status]));
    $("stub-badge").hidden = !st.stub;
  }

  async function boot() {
    applyState(await api("/api/state"));
    restorePanels();
    const saved = store.get("harmonia:channel");
    const first = S.channels.some((c) => c.id === saved) ? saved : firstChannel();
    if (PHONE.matches) {
      // A phone opens on its list; the channel is only the one that's marked, and nothing in it counts as read.
      S.current = first;
      S.view = "list";
      renderSidebar();
      updateTitle();
    } else await openChannel(first);
    booted = true;
    bootDone();
    // Only what was chosen on this page: a phone that reaches the Mac at a new address starts with empty storage, and
    // its defaults mustn't undo what the Mac already knows.
    if (store.get("harmonia:notify") || store.get("harmonia:muted")) tellPrefs();
    refreshCli();
    if (!away()) window.PhonesPage.load();
    // Something Harmonia needs is missing: open the page that says what.
    if (!away()) api("/api/setup").then((r) => r.checks.some((c) => !c.ok && !c.info) && openSetup()).catch(() => {});
  }

  // Shared with agent-page.js.
  window.TeamApp = { onLeave, askUnsaved, S, $, api, esc, byId, ago, toast, openChannel: (id) => ready.then(() => openChannel(id)), openDm, chLabel, seen, active, away, copyText, enterSends, openMenu, openAgentSession, currentChannel, kTok, STATUS, setSlack, renderSlackStatus, store, muted, fileUrl, INLINE_IMAGE, fileAction, quoteHtml, replyTextOf, chLabel };

  // ---------- The on-screen keyboard ----------
  // iOS lays the keyboard over the page: only the visual viewport shrinks, and the page may be pushed up to show the
  // field. The app takes exactly the part that's left (style.css, --app-h and --vv-top), so its header stays in view and
  // the composer sits on the keyboard.
  const vv = window.visualViewport;
  function fitKeyboard() {
    if (!TOUCH.matches || vv.scale > 1.01) return; // zoomed in, not typing
    const open = root.clientHeight - vv.height > 120;
    const end = stuck;
    root.classList.toggle("kb-open", open);
    if (open) {
      if (vv.offsetTop) window.scrollTo(0, 0);
      root.style.setProperty("--app-h", `${Math.round(vv.height)}px`);
      root.style.setProperty("--vv-top", `${Math.round(vv.offsetTop)}px`);
    } else ["--app-h", "--vv-top"].forEach((v) => root.style.removeProperty(v));
    if (end && S.view === "channel") toBottom();
  }
  vv?.addEventListener("resize", () => (fitKeyboard(), autosize()));
  vv?.addEventListener("scroll", fitKeyboard);
  // The composer takes its height from the thread (a second line, a file, a reply): the end stays in view if you were there.
  new ResizeObserver(() => TOUCH.matches && stuck && S.view === "channel" && toBottom()).observe($("messages"));

  connect();
  window.addEventListener("resize", autosize);
  setInterval(() => (S.view === "channel" && renderSessions(), window.PlanUsage.render()), 60_000); // keep "x min ago" and the pace marker fresh
  setInterval(() => !document.hidden && window.PlanUsage.refresh(), 5 * 60_000); // your other Claude use moves it too
  setInterval(() => {
    const ch = S.view === "channel" && currentChannel();
    if (ch) (ch.jobs || []).filter((j) => j.status === "running").forEach((j) => refreshJobCards(ch.id, j.id));
  }, 5000); // running jobs' elapsed time
})();
