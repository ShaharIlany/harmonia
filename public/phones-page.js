// The Phones page: let your iPhone use Harmonia from this Mac (phones.ts). Phone access on and off, pairing one with a QR
// code, the paired phones, and coming in through the tunnel. Only at the Mac: a phone can't open or change any of this.
(() => {
  const { S, $, api, esc, toast, openChannel, ago } = window.TeamApp;

  const view = () => $("phones-view");
  let phones = null; // from /api/mobile, and from the "phones" event on every change
  let busy = false; // a button's request is on its way
  let clock; // counts the pairing code down

  const pretty = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
  const KIND = { lan: "Your network", tailscale: "Tailscale", tunnel: "Tunnel" };

  // ---------- The light in the sidebar ----------

  function renderStatus() {
    const el = $("phones-status");
    const p = phones || { on: false, devices: [] };
    const n = p.devices.filter((d) => d.online).length;
    const [cls, text] = !p.on ? ["off", "Phones off"] : p.error ? ["bad", "Phones need you"] : ["ok", n > 1 ? `${n} phones here` : n ? "Phone here" : "Phones on"];
    el.className = `bridge-status ${cls}`;
    el.title = !p.on ? "Use Harmonia from your iPhone. Click to set it up." : p.error || `${p.devices.length} paired, ${n} connected now`;
    el.innerHTML = `<span class="dot ${cls}" aria-hidden="true"></span><span class="ts-text">${text}</span>`;
  }

  // ---------- The page ----------

  /** How a card's subject is doing, right after its heading. */
  const pillHtml = (cls, text) => `<span class="pill ${cls}" style="margin-inline-end:auto">${text}</span>`;

  function accessHtml(p) {
    const pill = !p.on ? pillHtml("off", "Off") : p.error ? pillHtml("bad", "Not running") : pillHtml("ok", "On");
    const where = p.addresses.map((a) => `<dt>${KIND[a.kind] || esc(a.kind)}</dt><dd><code>${esc(a.url)}</code></dd>`).join("");
    return `<section class="card">
      <div class="card-head"><h2>Phone access</h2>${pill}
        <button class="btn ${p.on ? "outline" : "default"}" data-on="${!p.on}" ${busy ? "disabled" : ""}>${p.on ? "Turn off" : "Turn on"}</button></div>
      <p class="hint" style="margin-top:8px">${p.on
        ? "Phones you paired can connect while this Mac is awake and Harmonia is open. Nothing else on the network can."
        : "Off: nothing outside this Mac can reach Harmonia. Turned on, the iPhones you pair can use it over your own network."}</p>
      ${p.error ? `<p class="hint" style="margin-top:8px"><b>${esc(p.error)}</b></p>` : ""}
      ${p.on && where ? `<dl class="kv" style="margin-top:12px">${where}</dl>` : ""}
      ${p.on && !p.error && !where ? `<p class="hint" style="margin-top:8px"><b>This Mac isn't on a network</b>, so no phone can reach it now.</p>` : ""}
    </section>`;
  }

  function pairHtml(p) {
    if (!p.on || p.error) return "";
    const c = p.pairing;
    if (!c)
      return `<section class="card"><div class="card-head"><h2>Pair a phone</h2>
        <button class="btn default" data-pair ${busy ? "disabled" : ""}>Pair a phone</button></div>
        <p class="hint" style="margin-top:8px">Install Harmonia on your iPhone, put it on the same Wi-Fi as this Mac, then show it the code you get here.</p></section>`;
    return `<section class="card"><h2>Pair a phone</h2>
      <div class="sk-pair" style="align-items:flex-start;margin-bottom:0">
        <div style="width:min(240px,100%);border-radius:8px;overflow:hidden;flex:none">${c.qr}</div>
        <div class="sk-body" style="min-width:220px;gap:12px">
          <p class="hint">On the iPhone, open Harmonia and scan this. Or pick this Mac there and type the code:</p>
          <span class="sk-code" aria-label="Pairing code">${pretty(esc(c.code))}</span>
          <p class="hint">For one phone. <span data-left></span></p>
          <p class="hint"><b>Only pair a phone that's yours.</b> It can do what you can do here, and that includes having the teammates run commands and change files on this Mac.</p>
          <div class="row-btns"><button class="btn outline sm" data-pair>New code</button><button class="btn outline sm" data-cancel>Cancel</button></div>
        </div>
      </div></section>`;
  }

  function deviceRow(d, p) {
    const seen = d.online ? `<span class="pill ok">Connected</span>` : `<span class="hint">${d.lastSeenAt ? `last here ${ago(d.lastSeenAt)}` : "not used yet"}</span>`;
    const push = !p.apns.configured ? "" : d.push ? "Gets notifications" : "Notifications not turned on there";
    return `<li class="sk-item" data-device="${esc(d.id)}">
      <span class="sk-av" style="--c:#4298ef" aria-hidden="true">📱</span>
      <div class="sk-main">
        <div class="sk-top"><b>${esc(d.name)}</b> ${seen}</div>
        <div class="hint">${[d.model && esc(d.model), `paired ${ago(d.createdAt)}`, push].filter(Boolean).join(" · ")}</div>
      </div>
      <div class="row-btns">
        ${p.apns.configured && d.push ? `<button class="btn outline sm" data-test>Send a test</button>` : ""}
        <button class="btn ghost-destructive sm" data-remove>Remove</button>
      </div></li>`;
  }

  const devicesHtml = (p) =>
    p.devices.length ? `<section class="card"><h2>Your phones</h2><ul class="sk-list">${p.devices.map((d) => deviceRow(d, p)).join("")}</ul></section>` : "";

  function moreHtml(p) {
    if (!p.on && !p.devices.length) return "";
    const tunnelOpen = S.tunnel && S.tunnel.state === "on";
    return `<section class="card">
      <div class="card-head"><h2>Notifications</h2>${p.apns.configured ? pillHtml("ok", "On") : pillHtml("off", "Needs a key")}</div>
      <p class="hint" style="margin-top:8px">${p.apns.configured
        ? "This Mac sends them to Apple itself, for phones where Harmonia isn't in front."
        : "While Harmonia is closed on the phone, notifications go through Apple, which takes a push key from an Apple Developer account. Set <code>apnsKeyFile</code>, <code>apnsKeyId</code> and <code>apnsTeamId</code> in <button type=\"button\" class=\"sk-link\" data-settings>Settings</button>."}</p>
    </section>
    <section class="card">
      <div class="card-head"><h2>Away from home</h2>${p.tunnel ? pillHtml("ok", "Through the tunnel") : pillHtml("off", "Off")}
        <button class="btn outline" data-tunnel="${!p.tunnel}" ${busy ? "disabled" : ""}>${p.tunnel ? "Turn off" : "Let phones in through the tunnel"}</button></div>
      <p class="hint" style="margin-top:8px">With Tailscale on the Mac and the phone, it works anywhere and needs nothing here. Or let paired phones in through the sidebar's tunnel${
        p.tunnel && !tunnelOpen ? ", which <b>isn't open now</b>" : ""}: its address is on the internet, and only a paired phone's token gets past it. Pairing itself always happens on your own network.</p>
    </section>`;
  }

  function page() {
    const back = window.TeamApp.currentChannel();
    return `
    <header class="ag-header">
      <button class="btn ghost icon sm menu-btn" data-menu aria-label="Back"><svg class="i" aria-hidden="true"><use href="#i-left"/></svg></button>
      <div class="ag-hero">
        <div class="ag-avatar" aria-hidden="true" style="--c:#4298ef">📱</div>
        <div class="ag-hero-text"><h1>Phones</h1><div class="ag-sub">Harmonia on your iPhone, from this Mac</div></div>
      </div>
      ${back ? `<button class="btn" data-back>← ${esc(window.TeamApp.chLabel(back))}</button>` : ""}
    </header>
    <div class="ag-scroll" id="ph-body"></div>`;
  }

  function draw() {
    renderStatus();
    const body = $("ph-body");
    if (S.view !== "phones" || !body) return;
    body.innerHTML = phones ? accessHtml(phones) + pairHtml(phones) + devicesHtml(phones) + moreHtml(phones) : `<section class="card"><p class="hint">Loading…</p></section>`;
    countDown();
    clearInterval(clock);
    if (phones?.pairing) clock = setInterval(countDown, 1000);
  }

  /** How long the code is still good. The Mac says when it's over; this is only the clock. */
  function countDown() {
    const el = view().querySelector("[data-left]");
    if (!el || !phones?.pairing) return clearInterval(clock);
    const s = Math.max(0, Math.round((phones.pairing.expiresAt - Date.now()) / 1000));
    el.textContent = `Good for ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} more.`;
  }

  function set(next) {
    const before = phones;
    phones = next;
    const fresh = before && next.devices.find((d) => !before.devices.some((x) => x.id === d.id));
    if (fresh) toast(`${fresh.name} is paired.`);
    draw();
  }

  /** One of the buttons: the answer is the page's new state, or an error to show. */
  async function act(path, body = {}) {
    busy = true;
    draw();
    try {
      set(await api(`/api/mobile/${path}`, body));
    } catch (err) {
      toast(err.message);
      await load();
    }
    busy = false;
    draw();
  }

  const load = () => api("/api/mobile").then(set, (err) => S.view === "phones" && toast(err.message));

  view().addEventListener("click", (e) => {
    const t = e.target;
    const b = (sel) => t.closest(sel);
    if (b("[data-back]")) return openChannel(S.current);
    if (b("[data-on]")) return act("on", { on: b("[data-on]").dataset.on === "true" });
    if (b("[data-tunnel]")) return act("tunnel", { on: b("[data-tunnel]").dataset.tunnel === "true" });
    if (b("[data-pair]")) return act("pair/start");
    if (b("[data-cancel]")) return act("pair/cancel");
    if (b("[data-settings]")) return $("setup-link").click();
    const d = phones?.devices.find((x) => x.id === b("[data-device]")?.dataset.device);
    if (d && b("[data-remove]")) {
      if (confirm(`Remove ${d.name}? It's disconnected at once and has to be paired again to come back.`)) act(`devices/${d.id}/delete`);
    } else if (d && b("[data-test]"))
      api(`/api/mobile/devices/${d.id}/test`, {}).then(() => toast(`Sent. It should show up on ${d.name} in a moment.`), (err) => toast(err.message));
  });

  window.PhonesPage = {
    /** After a reconnect: the server may have restarted, and a phone left or came meanwhile. */
    load,
    /** The state changed: a phone paired, connected or left, or another window changed something. */
    update: set,
    render() {
      view().innerHTML = page();
      draw();
      load();
    },
  };
  // The sidebar's light. Not on a phone, which has no business here and would only be refused.
  if (window.HarmoniaNative?.platform !== "ios") load();
})();
