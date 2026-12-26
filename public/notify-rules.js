// Which messages and finished jobs notify you, and with what words. One set of rules for the page's notifications
// (public/notifications.js) and the phone's pushes (the server, through notify-rules.ts), so the two never disagree.
// Pure: whatever the answer depends on comes in through ctx, and nothing here touches the page.
//   ctx: { user, teammate: { name, avatar } | undefined, channel: { name, dm, label } | undefined,
//          level: "all" | "mentions" | "off", muted, looking }
(() => {
  const plain = (text) =>
    text.replace(/```[\s\S]*?```/g, "[code]").replace(/:?-{3,}:?/g, "").replace(/[*_`>#|]/g, " ").replace(/\s+/g, " ").trim();
  const clip = (body) => (body.length > 180 ? body.slice(0, 179) + "…" : body);

  // What a permission card asks for, in full. The card's summary is cut short for the chat ("Bash: git log --one…"),
  // but for a command the rule holds all of it: "Bash(<command>)".
  function asked(p) {
    const command = p.tool === "Bash" && /^Bash\(([\s\S]*)\)$/.exec(p.rule || "");
    if (command) return `Bash: ${command[1]}`;
    if (!p.summary) return p.tool;
    return p.summary.startsWith(p.tool) ? p.summary : `${p.tool}: ${p.summary}`;
  }

  // Everything a teammate says to you (replies, questions, errors, permission cards), whenever you're not looking at
  // that channel. Not the 5-minute job status updates.
  function forMessage(m, ctx) {
    const t = ctx.teammate;
    if (ctx.level === "off" || !t || m.kind === "status" || m.kind === "job" || m.meta?.interim || ctx.looking) return null;
    const forMe = m.kind === "permission" || m.kind === "tools" || new RegExp(`@${ctx.user}\\b`, "i").test(m.text);
    if (ctx.level === "mentions" && !forMe) return null;
    // A muted channel stays quiet, except when a teammate is stuck waiting for your OK.
    if (ctx.muted && m.kind !== "permission" && m.kind !== "tools") return null;
    const c = ctx.channel;
    const where = c && !c.dm ? ` · #${c.name}` : "";
    const say = (title, body, urgent, category = "MESSAGE") => ({ title, body: clip(body), urgent, category });
    if (m.kind === "permission") {
      // The notification can have an Allow button, so it says the whole command. When that doesn't fit, it says so
      // with a category of its own, and the phone offers to read it instead of allowing it unseen.
      const what = `wants to use ${asked(m.meta.permission)}`.replace(/\s+/g, " ").trim();
      const whole = what.length <= 180 && !what.endsWith("…");
      return say(`${t.avatar} ${t.name} needs your OK${where}`, what, true, whole ? "PERMISSION" : "PERMISSION_LONG");
    }
    if (m.kind === "tools") return say(`${t.avatar} ${t.name} asks for a tool${where}`, `${m.meta.toolRequest.tools.map((x) => x.name).join(", ")}: ${m.meta.toolRequest.reason}`, true);
    if (m.kind === "error") return say(`⚠️ ${t.name} hit an error${where}`, plain(m.text), false);
    return say(`${t.avatar} ${t.name}${forMe ? " needs you" : ""}${where}`, plain(m.text), forMe);
  }

  // A job that just stopped running. `before` is the job as it was before this change; ctx.teammate is the job's.
  function forJob(before, job, ctx) {
    if (ctx.level !== "all" || !before || before.status !== "running" || job.status === "running" || ctx.looking) return null;
    if (ctx.muted && job.status !== "blocked") return null;
    const t = ctx.teammate;
    const c = ctx.channel;
    const what = { done: "finished", failed: "failed", stopped: "stopped", blocked: "needs permission" }[job.status] || job.status;
    return {
      title: `${t ? t.avatar + " " : ""}${job.id} ${what}${c ? ` · ${c.label}` : ""}`,
      body: clip(job.title),
      urgent: job.status === "failed" || job.status === "blocked",
      category: "JOB",
    };
  }

  window.NotifyRules = { forMessage, forJob, plain, asked };
})();
