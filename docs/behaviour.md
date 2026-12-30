# How Harmonia behaves

## Chat sessions and jobs

Every teammate has two kinds of Claude Code session:

- **One chat session**, in the **TeamAgents** project (`~/TeamAgents`, `teamAgentsDir`
  or `TEAM_AGENTS_DIR`). It's the same session for every channel, titled
  `[Name] Harmonia chat`. It answers in the chat, asks you questions, and decides
  per request whether to do it itself or start a job. It runs as an inline
  agent (`--agents`) with the agent's own tool allowlist minus file edits
  (`Edit`, `Write`, `NotebookEdit`), so quick lookups (an email, a meeting, a
  ClickUp task, a file, `git status`) and Outlook drafts happen in the chat
  turn. It also gets `start_job` (brief, done_when, approved_actions), `check_jobs`, `read_job`, `message_job` and `stop_job` (`job-tools.ts`, a
  stdio MCP server that calls back into the app with a token that's valid for
  that turn only). Its system prompt is `chat-rules.md` plus the agent's
  instructions. Model and
  effort are set per teammate on its settings page ("Chat side").
- **Jobs** for the real work: `claude -p --agent <id>` in the channel's folder,
  one session per job, titled `[Name] #channel · title`, with the agent's tools,
  memory, model and effort from `~/.claude/agents/<id>.md` and `job-rules.md`
  appended. Each appears as a card in the chat and in the sessions panel. When
  it finishes, its report goes back to the teammate's chat session as an event.
  The agent file's model is the default: starting a job, the teammate can pick
  `model: "opus"` or `"sonnet"` for that one job (Opus costs about twice as
  much), shown on the job card. A continued job keeps its model, since changing
  it makes the job re-read its whole session. (Jobs from before this that were
  started as `size: "small"` keep running at Sonnet and medium effort.) Each
  job also records `baseline`: the input tokens
  of its first API call, i.e. what it carries before it has done anything.

**Messaging a running job.** A teammate can send its own running job in the
channel a message (`message_job`): a correction or a new fact, without stopping
it. The job reads it after the tool call it's in, so a long command has to end
first. The message shows on the job card ("not read yet" until the job has it)
and in the transcript. It approves nothing by itself: a new yes from you goes in
the tool's `approved_actions`, as when starting a job, and shows on the card. A
job that has given its answer, ended or been stopped takes no messages: the
teammate is told it wasn't delivered and continues the job instead (or, if the
job waits on a permission card, waits for your decision). If a job
ends before reading one, the teammate is told that too. A message that arrives
while the job writes its answer gets a turn of its own; if that turn fails or is
stopped, so is the job, even if a later message's turn works, and the report has
the answer, the error and the unfinished message. The same goes for the brief's
own turn. While a job's permission card
waits for your decision, the job can't be continued either (`continue_job`):
Allow runs it again by itself. If you allow a second card while the job runs, it
runs once more with that when the current run ends; if you deny one, it keeps
running without it. Refused the same request again in that run (or in its next
one, if you denied it while the job wasn't running), or in the one that follows an
Allow, it posts no new card. A request also gets no second card while its first
one waits. The same request means the same card text, which is the whole
command or path, however long: a Write to another file gets
its own card, also when one run is refused both. But Allow and Deny are for the tool (for Bash, that exact command),
so your answer to one card also settles the job's other cards for that tool, and
a denial counts for all of those. The card says so when Allow covers more than the
request it shows, for example "Allow once: this job may write to any file, also
when it's continued. Always: so may every job in this channel, from now on." A
Bash card has no such line: both buttons are for that command. While one of its
cards waits, the job stays "Needs permission", also when you deny another; it's
"Stopped" once you've denied the last one.
Denying a card left over on a job that has already ended doesn't change how it
ended. A session never has two runs at once. (Jobs run with
`--input-format stream-json`, and Harmonia closes their stdin at the answer.)

**Job transcript.** The Transcript button on a job card (or in the Sessions
panel) opens a side panel with what the job's Claude Code session did: its
brief, the teammate's text and every tool call, collapsed to one line that opens
to the input and result. Each entry shows the time the session file records for
it (the full date on hover), with a line where the day changes. While the job
runs it follows new lines every 1.5 s; scroll up and it stops following and
shows "New activity". Subagent calls open to their own steps. Long files load
the end first, with "Load earlier" above. "Pop out" opens the same view as a
page in the browser. It reads the session file Claude Code keeps on this Mac, so
it shows nothing if that file is gone, and it doesn't show thinking. The
transcript API only answers requests addressed to this server's own host name.

**Waiting on you.** The button next to Sessions lists what the open channel needs
from you: teammates' messages that @mention you, and the permission and tool cards
you haven't decided. Answer from the list (it goes out as a reply, so it reaches
that teammate), decide the card, or press Done. Replying or reacting in the chat
or in Slack clears a message too, as does a plain answer to the teammate that
asked last. Recently cleared ones can be reopened.
When you open the list with its button, a fresh Haiku run reads the channel's
conversation, from ten messages before the oldest open message to the end, and
closes the messages it has already settled: a later message from you or from the
teammate who asked answered, withdrew or replaced it. It also reads the job,
permission and tool cards as evidence: a later card with a clear outcome (a job
that finished, a permission you allowed) can settle a question it plainly
answers, and a card that is still waiting, blocked or ambiguous settles nothing.
The cards themselves are never closed by it. Hover one under Recently
cleared for the reason. It keeps any it isn't sure of, never changes a chat
message, skips a channel nothing happened in since the last check, skips archived
channels, and runs only when you click the button: not when the app starts with
the list already open, and not when you switch channels. If it wants to close more than
five at once, it closes none. Left alone: a message with several questions, one
you're writing an answer to (if you start writing after the check, it comes
straight back), and one you reopened (it stays open for good).

**Prompt caching.** All chat turns run in one folder. The chat system prompt
holds nothing per channel or per turn, and each turn only appends the channel's
new lines, so the cached prefix stays put. Runs set
`CLAUDE_CODE_PROMPT_CACHE_TTL=1h`. Hover a message's time, or look at the
sessions panel, to see how much input came from the cache.

**Compaction.** Every API call re-reads the whole conversation, so a session
that only grows costs more with each step, and more again when its cache has
gone cold and the whole thing is written back. With a 1M-token window nothing
ever compacted: chat sessions reached 600k, and jobs continued round after
round (`continue_job`) reached 590k. So runs set
`CLAUDE_CODE_AUTO_COMPACT_WINDOW`: 100k for chat sessions (each turn brings the
channel's new messages anyway) and 200k for jobs. Claude Code compacts about
13k below it, and the typing bar or the job says "compacting the conversation"
meanwhile. `HARMONIA_CHAT_COMPACT_WINDOW` and `HARMONIA_JOB_COMPACT_WINDOW`
change them (`150k`, `300000`; Claude Code's smallest is 100k), and `off`
leaves the model's own window.

Each teammate can have its own limit, one for chat and one for jobs, on its page:
100k, 150k, 200k, 300k, 400k, 600k or Off (the model's whole window). A higher
limit remembers more, but every step costs more. It beats the variables above
and an inherited `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, and applies from the
teammate's next turn or job; a continued job uses the current value. Claude Code
never goes past the model's own window, so a limit above it does no harm.
Default leaves things as described above.

**Plan usage.** The top of the sidebar shows your Claude plan's 5-hour and
weekly usage, with when each resets. Every CLI run reports them (the
`rate_limit_event` in its stream). When nothing has reported them for 5 minutes
and the page is open, the server runs a one-word Haiku probe with no tools and
no saved session. They count all your Claude use, not just this app. No dollar
amounts are shown. The bars pace you the same way as the `usage-limits-band`
Claude Code mod: a grey marker shows where usage would be now if spread evenly
over the window, the fill turns amber or red when you're 5 or 15 points ahead
of it (or past 80% / 90%), and a line says whether you're on pace and, if
you're running hot, when you'd run out before the reset.

**Usage page.** Click the meters to see what the runs cost: every chat turn, job,
Mozart decision, job status update and usage probe adds a line to `usage.jsonl`
in the data folder, and the page adds them up by kind, teammate, model, channel
and day (Claude Code's own cost estimates). A resumed session reports what the whole
session has cost so far, so a run's cost is the step from that session's
previous total. Lines from older builds, which held the running total, are
fixed once when the app starts.

**One reply at a time.** A teammate's chat session answers one channel at a
time. Other channels that need it wait in a queue (the typing bar says "busy in
#x, then here"). Jobs run in parallel and don't block the chat.

**Start a fresh session** on a teammate's page forgets the chat conversation.
Jobs and memories stay.

## How it behaves

- **Who answers: Mozart.** `@Name` anywhere, or `Name, …` at the start, goes
  to that teammate, and so does a reply to a teammate's message.
  Anything else, the channel's **Mozart** decides (`mozart.ts`,
  `mozart-rules.md`): one teammate, several, or nobody. Each channel has its
  own Mozart, a Claude Code session on Haiku 5.5 with no tools, so it knows
  the channel's conversation: who asked you what, who you're talking with,
  whose work a new topic is (by each teammate's role and *routing keywords*,
  teammate page → Profile). Each decision appends only the new lines, so the
  rest comes from the prompt cache; it takes about 2 seconds. Nothing shows
  while it thinks: the teammate it picks starts typing. Its pick shows under
  the message: "🎼 Mozart → Elliot · Elliot's code fix". Its sessions run in
  `mozart/` in the data folder, titled `[Mozart] #channel`, and start over
  when one grows past 60k tokens. If a decision fails or takes over 45 s, a
  rule decides instead: a teammate waiting on your answer gets it, else the
  teammate you were just talking with, else Emily ("→ Emily · nobody in the
  conversation (Mozart failed)"). The note's tooltip says which decided:
  Mozart, or a rule because Mozart didn't (`meta.routeBy`).
  After changing `mozart-rules.md`, run `bun evals/mozart-eval.ts` (or
  `bun run eval:mozart`): 51 routing cases in `evals/mozart-cases.json`, one
  fresh Haiku call each, pass/fail per case, exit code 1 under 90%. `--dry`
  prints the prompts without calling anything.
- **A reaction instead of a turn.** Mozart also reads each message of yours
  that names its teammate, and decides whether all it needs is an
  acknowledgment: you thank a teammate, say "ok" to something finished, or
  turn down a suggestion that asked you nothing. Then the teammate doesn't run:
  its emoji (🙏, 👍, 🎉…) goes on your message, here and in Slack, and the line
  under it says "🎼 Mozart: Elliot reacted instead · thanks Elliot". Anything
  that also asks something, gives work, says yes to an offer or pushes back
  gets an answer. For a message that names its teammate, the decision waits at
  most 15 s; then the teammate answers as usual. The teammates read your
  message later with "(reacted: Elliot 🙏)", so they don't answer it again.
  An instruction (stop, pause, hold on, wait, cancel) is never just a
  reaction, and neither is any message to a teammate with a job running in the
  channel: whatever Mozart says, that teammate gets a turn. So does a message
  that answers a teammate's open question (the teammate that's waiting on you,
  or one with an open question that you reply to or name), even a "thanks" or
  a "no thanks": the teammate can answer with just an emoji itself. A plain
  message counts as the waiting teammate's answer even if Mozart also sends it
  to someone else.
- **After a teammate's message, too.** A teammate's `@Name` wakes that
  teammate (a handoff), unless it's in the same sentence as a question to you,
  and a question to you waits for you. Otherwise Mozart reads the reply and
  decides whether anyone follows up: usually nobody, but "Murphy, can you try
  to break it?" without the `@` wakes Murphy. A note shows only when it wakes
  someone.
- **Protected folders:** every `claude` the app starts runs in a macOS
  sandbox (`sandbox.ts`, `sandbox-exec`) that blocks the folders macOS asks
  permission for: Desktop, Documents, Downloads, Music, Pictures, Movies,
  iCloud Drive, `~/Library/CloudStorage`, Mail, Messages, Safari, Calendars,
  Contacts, Notes, Reminders, other apps' data (`~/Library/Containers`) and
  `/Volumes`. A teammate gets "Operation not permitted" there, so it never
  triggers a permission prompt for Harmonia. It can move things into the
  Trash but not look inside. Allowed anyway: the channel's own folder, and
  anything in `settings.json` `"protectedAllow": ["~/Downloads"]` (read on
  every turn, no restart). `"protectedGuard": false` turns the sandbox off.
  A sandboxed process can't start its own sandbox: Chrome needs
  `--no-sandbox` (Playwright's default) and `swift build` needs
  `--disable-sandbox`.
- **Feedback:** ✎ next to React and Reply on a teammate's message (or
  "Feedback for …" in its ⌄ menu) opens a box for your feedback; Enter sends,
  Shift+Enter adds a line. It's posted in the channel as a reply to that
  message, and starts a job for the teammate who wrote it, with
  `feedback-rules.md` around it: the message, the 40 messages before it, the
  job's brief and report when it's a job card, the teammate's instructions
  file and memories, and the team rules. The teammate works out how its rules
  led to the message and amends its own instructions to include the feedback,
  keeping every intended behavior and the file as short as it can. A lesson
  for the whole team goes into `team-rules.md` in the data folder instead: if
  that file exists, its text is added to every teammate's rules under "Team
  rules from you" (read on every turn). Its report
  comes back in the chat like any job's.
- **Handoffs:** a teammate's `@Name` wakes that teammate, unless it's in the
  same sentence as a question to you. Teammates write a name without `@` when
  they don't need that person yet (Mozart still decides whether they're
  needed now). A woken teammate first checks it's really
  its turn; if not, it answers `(no reply)` and nothing is posted (chat-rules.md,
  "Is it your turn?"). After 8 agent turns without you, the chat pauses
  and offers Continue. "Pause the chat after" on the settings page
  (`pauseAfterTurns`) changes the number or turns the pause off; a new number
  counts from your next message or Continue, Off applies at once.
- **Heading out:** the button beside the theme button is for when you leave,
  go to sleep or restart the Mac. Running jobs are asked to stop at a safe
  point, leave their files as they are and report what's done and what's
  left; it approves nothing, so nobody commits or sends because of it. A reply
  that's being written gets to finish, and messages and reports a teammate
  hadn't got to wait, also one Mozart was still choosing someone for. A job
  that had already answered, but still had something running (tests, a dev server,
  a subagent), is closed. Nobody can tell whether it was waiting for that, so the
  list says "May not be finished" and what was running: tick **Continue it when
  you're back**, or it stays as it is. Its teammate gets the report either way.
  A bar at the top counts them ("Heading out: 3 of 5 stopped, 2 still saving")
  and turns green when it's safe to close. It shows on every page: a chat, no
  chat open, a teammate's page, Slack, usage and settings. After 5 minutes
  whoever is left is stopped, with the last known step in the list.
  Click the bar for the list: chat, teammate, what stopped, where it was, or
  that it failed.
  - Each teammate with a running job says in that job's chat that it's closing
    it, and once it has stopped, that it's closed, with what's done and what's
    left in short (the lines the job gave when it was asked to stop), and what
    it still needs your OK for. When that isn't all of the report, it ends with
    "…" and says the whole one is on the job's card. A job that failed, left no
    report or was cut off says that, with its last known step, and why it was cut
    off: it didn't stop in time, you sent the list, or Harmonia closed. Several
    jobs of one teammate in a chat share the two messages. When everything has
    stopped and the list is saved, the chat you pressed the button in says it's
    safe to close, and what's left in each job: teammate, chat, job, and what it
    said is left. A finished job is only counted, unless its report has anything
    that isn't clearly under Done or Left: then it's named too, with its card to
    read. It names 10, first those that weren't saved (failed, cut off or
    without a report), and says how many more there are. The bar counts the ones
    not saved, too. It also names replies that were cut off. With no chat open, it's
    the first chat that had something going. A linked Slack channel gets all of
    these. Harmonia writes them itself: no model run, nobody is woken, and they
    don't count towards the pause. What it couldn't say because the app closed
    comes at the next start.
  - A job can only read that it should stop between two tool calls, so one in the
    middle of a long command stops when that ends, or after the 5 minutes. It posts
    no progress updates meanwhile.
  - While it's on, you can write as usual, and the teammates answer briefly.
    No job starts or goes on, whoever asks (a teammate, a card, Try again,
    Slack, MCP). Allow on a card is kept, and the job goes on with it later.
  - It stays on until you turn it off, also after a restart, an update or a few
    days: the list is `heading-out.json` in the data folder, written as each
    one reports. If it can't be written (a full disk), the bar says so in red
    and Harmonia keeps trying. If it can't be read at the next start, the bar
    says that too, keeps the lines that still make sense, and a copy stays
    beside it (`heading-out.json.corrupt-…`).
  - A job that was refused a tool before it paused shows its Allow / Deny card
    as usual. Resumed without an answer, it goes on without that tool.
  - **Resume everything** continues each job in its own chat and session, and
    wakes whoever was cut off or had messages waiting. If the app closes
    halfway, or in the first 10 seconds after, what was still going comes back in
    the list. An archived chat, or a chat or teammate that's gone, is left out,
    and the list says so.
  - A job stopped before it had read what it was told (it was still waiting for an
    old run, say) is told that again, instead of only to continue. It may have begun
    after all, if Harmonia was killed right then, so it's told to check what's done
    or sent first.
  - If Harmonia was killed, the `claude` runs it left behind on these sessions
    are stopped at the next start: only processes it noted itself (`claude-runs/` in
    the data folder) whose start time still matches. One it can't be sure of is
    left alone, and its job or teammate waits until that run is gone. After a minute
    the chat says so, with the process number and what to do (not in Slack, if the
    chat is linked).
    With Heading out off it's the same after a crash: continuing a session stops
    its old run first.
    What an old run had started itself (its dev server, say) can stay up if the run
    had to be killed by force.
  - **Send the list to …** resumes nothing: the teammate you pick gets the list
    in your DM with it, and is the pick next time (Emily at first). The list is
    cleared only once that message is saved.
- **Job status updates:** every 5 minutes while a job runs
  (`HARMONIA_STATUS_MINUTES`), its teammate posts what's happening, what's
  done and what the job is waiting for. A one-shot Haiku call (`quickAnswer`
  in `runner.ts`, no tools, no saved session) writes it from the job's last 30
  steps: its narration, tool calls and results. The chat session isn't
  involved, and teammates don't read these updates as chat lines. If the call
  fails, the update falls back to the job's latest words and current step.
- **Leftovers:** `claude -p` doesn't exit while a background command it
  started is still running (a dev server, a browser driver), so a job that
  has answered can stay open. Its update then says so once, instead of
  repeating its last step. Harmonia waits until the last of those commands
  with a `timeout` of its own has reached it (Claude Code stops a background
  command at its timeout and wakes the job), at most 3 hours, or ten minutes
  after the answer (`HARMONIA_LINGER_MINUTES`) for commands without one. Then
  it closes the job with that answer and stops what it started, and the
  report says so. A background command that ends sooner wakes the job for
  another turn, and that answer adds to the report; if that turn fails, the job
  is still done (or still waits on its permission card), with a note about the
  error above its answer. The job rules tell
  teammates never to end a turn to wait for something, since a turn's end is
  the job's report. Stopping a job that has already answered counts as done
  (unless it was back at work on another turn: then it's stopped): the
  teammate gets the report, and no Allow cards are posted, since allowing one
  would start the stopped job again. The job rules (job-rules.md) also tell
  teammates to stop what they started before they report.
- **Open in Claude:** a job's session opens in the Claude app from its card,
  its message menu, the sidebar or View in Claude in Slack, once the job has
  ended. Not while it runs: the app would resume the session next to the
  job's own run, answer the last step on its own and fork the session.
- **Channel names** are in English: letters, numbers, spaces and punctuation.
  Spaces and punctuation become hyphens, and capitals become small letters.
  Anything else (another alphabet, accents, emoji) is refused, in New channel,
  in Slack's `new channel` and through MCP. A Slack channel with such a name
  still links, as `#slack-channel` here. What's written in a channel can be in
  any language.
- **Menus:** right-click (or Shift+F10 on, or on a phone long-press) a message, a channel or a
  teammate. A message: react, reply, copy, try again, open or stop its job,
  message the teammate, and when it was sent and what it cost. A channel: mark
  read or unread, pin to the top, mute, status, ClickUp task, open its folder,
  archive (also under ⋮ in the header). Pins, mutes and unread counts are kept
  per browser. A muted channel still notifies you when a teammate needs your OK.
  A message's hover buttons (react, reply, feedback, ⋯) sit beside it, never over
  its text. Esc or × closes the side panel (Sessions or Waiting on you).
- **Long chats:** only the last 100 messages of a chat are drawn, so a chat with
  thousands stays as fast as a short one. Older ones are added above as you
  scroll up, without moving what you're reading (also when a picture above it
  loads late), and when you jump to one. Home and End (⌘↑ and ⌘↓ on a Mac) go to
  the chat's first and last message. Back at the end they're taken off again, except from a message you opened, selected
  text in or are focused on. In a browser, ⌘F (Ctrl+F) draws the whole chat
  first, so the browser's find sees all of it; its menu's Find only sees what's
  drawn. The Mac app has no find.
- **No chat open:** Esc first cancels what's open, one thing a press (the @
  picker, a menu or dialog, a reply, the transcript, the side panel). A side
  panel docked beside the chat is left as it is, unless the focus is in it: only
  one lying over the chat, in a narrower window, is closed first. With
  nothing left it closes the chat and shows a standby page, or the chat list in a
  narrow window. No chat counts as being read there, so new messages show as
  unread and notify, also in the one you closed. Its unsent text and files are
  there when you open it again. A reload stays on standby (the unsent ones go, as
  with any reload).
  A job card's footer says its state: "Done 09:41", "Failed …", "Stopped …", or
  "Waiting for your OK since …" with a link to the request; a teammate's words
  show above the cards its turn started.
- **Reactions:** your emoji on any message (its menu, or ☺ beside it); click
  your reaction to take it off. Teammates react when Mozart says a reaction is
  enough (above), or by answering with only an emoji.
- **Files:** 📎 in the composer, drop files anywhere on the channel, or paste
  them (a screenshot, a picture copied from a page, a file copied in the
  Finder; text copied from Word or Excel still pastes as text). Up to 10 files
  of up to 100 MB on a message, with or without words. They upload while you
  type and wait above the composer (× takes one off; they stay with their
  channel if you switch away). Pictures show in the bubble (click one for a
  viewer, ← → between them); other files are cards that open in their app.
  A message's menu has **Show in Finder**. Each file is copied into the data
  folder, `attachments/<channel>/<id>/<name>` (`attachments.ts`), and the
  teammates read it under the message as `attached file: <path> (type,
  size)`: they open it with Read (images and PDFs too) and put the path in a
  job's brief. That works for files from Downloads or the Desktop, which the
  sandbox otherwise keeps them out of. Uploads that never went out are
  deleted the next time the server starts.
- **Unsent messages:** what you've typed, the files and the message you're
  replying to stay with their chat until you send them; another chat shows its
  own. They're kept while the window is open, not over a reload.
- **Home and End:** in a message box they go to the start and end of the line,
  with Cmd or Ctrl to the start and end of the whole text, and Shift selects,
  on a Mac too.
- **Reply to a message:** hover a message → ↩ beside it, or Reply in its menu. The composer shows what
  you're answering (Esc cancels), and the posted message quotes it (click the
  quote to jump there). A reply to a teammate's message goes to that teammate
  (Mozart only decides whether a reaction is enough); an @mention in the reply
  wins instead. The
  teammate's turn shows `Alex (replying to Leo's message "…"): text`.
- **Tool requests:** a teammate that lacks a tool calls `request_tool` (a
  team tool, like `start_job`). `tool-catalog.ts` resolves the names (built-ins
  plus the ClickUp, Microsoft 365 and Meetings connector tools; typos get suggestions) and
  an Approve / Deny card appears. Approve adds both names of each tool (app and
  CLI form; the app form's connector id is read from the agent files) to `~/.claude/agents/<id>.md`, so the teammate has it for good, in
  the chat and in jobs; either way it hears back as an event and carries on.
- **ClickUp task:** "+ ClickUp task" next to a channel's name (or the
  channel's menu) tags it with a task. Accepts a custom task id (`ABC-123`, or `123` when `clickupTaskPrefix`
  is `ABC`), an internal id, or a task link. The task shows as a pill in the sidebar and the header. Clicking the
  header pill opens it in Chrome (`open -a "Google Chrome"`, falling back to
  the default browser); ✎ changes or removes it. Every chat turn in the
  channel tells the teammate the task id and link. Custom ids link through
  `clickupWorkspace` in `settings.json`.
- **Task links:** any task id with your `clickupTaskPrefix` (`ABC-123`) in a message (plain, in a table, or alone in
  backticks) links to that ClickUp task, with no tagging needed (`linkTasks` in
  `markdown.js`; it needs `clickupWorkspace` and `clickupTaskPrefix`). In the app, ClickUp links open
  in Chrome, and other links in the default browser.
- **Channel status:** the channel's menu tags it In progress, Waiting for
  response or For later, and the chat list groups channels by tag (newest
  message first, pinned ones on top). The search box (⌘K) filters channels by
  name, task or a job's title, and the DMs by teammate name or role; Enter opens
  the first match. Archived channels fold away at the bottom of the list, muted,
  with an archive icon and no unread count. They're read-only:
  you can't post, nobody is woken there, and archiving is refused while a
  teammate or job is still working in the channel. Unarchive from the bar at
  the bottom of an archived channel, or from its menu.
- **Activity marks:** next to a channel's or DM's name, moving dots while a
  teammate is thinking or writing there (not while it's only queued), and a
  spinner while jobs run there, with their number when more than one. Hover for
  who. A job waiting for your OK isn't running: its card shows in the chat.
- **Errors:** a failed turn leaves its messages unread, and the error has a
  **Try again** button. A chat session file that disappeared is replaced by a
  new session automatically.
- **Permissions:** each channel's menu has a Permissions choice for its jobs:
  run everything without asking (`bypassPermissions`), edit files freely and
  ask before commands (`acceptEdits`), or ask before edits and commands
  (`default`). The header's second line shows the channel's choice next to its
  folder ("Runs without asking", "Asks before commands", "Asks first"); click it
  to change it. Asking shows the Allow once / Always / Deny cards. A channel with
  no choice gets settings.json `"permissionMode"` (`bypass`, `acceptEdits` or
  `ask`, "Permissions for new channels" on the settings page), else `bypass`
  where the sandbox is on (the Mac) and `acceptEdits` where it isn't. Chat turns stay on bypass (no file-edit tools, and they have
  no cards) unless they have no tool list and no sandbox.
- **DMs:** click a teammate in the sidebar for your DM with them: a channel
  of its own (`dm` set on it, made the first time you open it), shown under the
  teammate with its unread count. Only that teammate reads it and only that
  teammate is woken there, whoever your message names, and Mozart stays out.
  Its turns say "your DM with Alex", and an @mention it writes wakes nobody.
  Jobs it starts run in the default folder, like any channel's.
- **Teammate settings:** right-click a teammate in the sidebar (or click its
  avatar or name in a message, or ⚙ in its DM's menu). Name,
  avatar, role, colour and the chat model and effort live in `team.json`. Job
  model, effort and instructions are written to `~/.claude/agents/<id>.md`. Memories are the files in
  `~/.claude/agent-memory/<id>/`.
- **Claude CLI sign-in:** the sidebar shows whether the `claude` CLI is signed in;
  signed out, a banner over your name has **Quick login** (the Setup check's sign-in
  item has it too), which opens Terminal on `claude auth login --claudeai`. Slack's
  status keeps its own place under your name.
- **Unsaved edits:** leaving a teammate's page or the settings with changes you
  haven't saved asks first: Save, Discard or Keep editing.
- **Safety:** the server listens on 127.0.0.1 only, and accepts API calls and
  the WebSocket only from its own page. Teammates draft emails and posts but
  don't send them without your OK.
- **Slack:** see [Slack](slack.md).
