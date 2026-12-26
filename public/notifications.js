// Notifications: what a teammate says or finishes while you are not looking at that channel.
(() => {
  const { S, $, store, muted, byId, chLabel, openChannel } = window.TeamApp;

  // Everything a teammate says to you (replies, questions, errors, permission cards) and finished jobs, whenever
  // you're not looking at that channel. Not the 5-minute job status updates. In Harmonia.app these become macOS
  // notifications (the app sets window.__teamAppActive); in a browser they're web notifications.
  let notifyLevel = store.get("harmonia:notify") || "all";
  $("notify-level").value = notifyLevel;
  $("notify-level").addEventListener("change", (e) => {
    notifyLevel = e.target.value;
    store.set("harmonia:notify", notifyLevel);
    if (notifyLevel !== "off" && "Notification" in window && Notification.permission === "default") Notification.requestPermission();
  });

  const lookingAt = (channelId) =>
    !document.hidden && document.hasFocus() && window.__teamAppActive !== false && S.view === "channel" && S.current === channelId;
  // What notifies, and in what words, is in notify-rules.js: the phone's pushes follow the same rules.
  const { forMessage, forJob, plain } = window.NotifyRules;
  function context(channelId, agentId) {
    const c = S.channels.find((x) => x.id === channelId);
    return {
      user: S.user,
      teammate: byId(agentId),
      channel: c && { name: c.name, dm: c.dm, label: chLabel(c) },
      level: notifyLevel,
      muted: muted.has(channelId),
      looking: lookingAt(channelId),
    };
  }

  function show(channelId, notice, message) {
    if (!notice || !("Notification" in window) || Notification.permission !== "granted") return;
    const { title, body, urgent, category } = notice;
    // The apps' shells pick the notification's buttons (Reply, Allow, Deny) by category, and answer that message.
    const data = { channel: channelId, urgent, category, ...(message && { message }) };
    const n = new Notification(title, { body, data, tag: `${channelId}:${Date.now()}` });
    n.onclick = () => (window.focus(), openChannel(channelId), n.close && n.close());
  }

  const notify = (channelId, m) => show(channelId, forMessage(m, context(channelId, m.author)), m.id);
  const notifyJob = (channelId, before, job) => show(channelId, forJob(before, job, context(channelId, job.agentId)));

  // Used by app.js (the live events, the unread count, the composer) and the replies.
  window.Notifications = { notify, notifyJob, lookingAt, plain, askPermission: () => notifyLevel !== "off" && "Notification" in window && Notification.permission === "default" && Notification.requestPermission() };
})();
