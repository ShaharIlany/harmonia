# Harmonia

Harmonia is a local group chat where six Claude Code "teammates" (Dali, Leo, Elliot, Sherlock, Murphy, Emily; `team.json`) answer in channels. It is a Bun/TypeScript server with a plain-JS web UI in `public/`, a Swift Mac shell in `macapp/`, a Swift iPhone app in `iosapp/` and a C# Windows shell in `winapp/`. All of them show the same page, so a feature in `public/` or the server is in every app at once. The only runtime dependencies are `@modelcontextprotocol/sdk` and `zod`, for `/mcp`. README.md is the short intro and `docs/` is the user manual; this file is the map.

**Main flow.** A user message (`Team.userMessage`, `team.ts`) → Mozart (`mozart.ts`, `decide`) picks who answers, or only a reaction, or nobody → the teammate's chat session (`Team.start`, run by `runAgent` in `runner.ts`, one session per teammate, shared by all channels) → optionally a job (`startJob` / `runJob`: its own Claude Code session in the channel's folder, started through the `start_job` tool from `job-tools.ts`) → the job's report comes back to the chat session as an event.

## Modules
- `server.ts` HTTP + WebSocket API and static files; `plain-error.ts` what any listener answers when handling a request threw; `main.ts` entry of the compiled binary (`--job-tools` runs `job-tools.ts`).
- `team.ts` the core. Sections, by banner: From the user (routing, `coordinate`) · Restarting for an update · Chat turns (`wake`, `next`, `start`, `afterReply`) · Jobs (`startJob`, `runJob`, `postJobStatus`). `chatPrompt` and `jobPrompt` build the prompts from the `*-rules.md` files.
- `mozart.ts` per-channel coordinator (Haiku, no tools) and the fallback rules when it fails. `roster.ts` loads `team.json`, @mention parsing.
- `runner.ts` runs `claude -p`, tool lists, usage, and the stub (`stubRun`). `job-tools.ts` the stdio MCP server for chat sessions. `tool-catalog.ts` tools a teammate can request.
- `store.ts` channels, messages, jobs and sessions as JSON in the data folder. `attachments.ts` files on messages. `projects.ts` Claude projects for a channel's folder.
- `agents.ts` reads and writes `~/.claude/agents/<id>.md` and `~/.claude/agent-memory/<id>/`.
- `paths.ts` data folder, `settings.json`, embedded-file detection. `env.ts` reads `HARMONIA_*` (or the old `TEAM_CHAT_*`).
- `slack.ts` the Slack bridge. Sections: Setup · Teammates as Slack members · DMs with a teammate · Slack → Harmonia · Reactions and ⚠️ feedback · Buttons and boxes · Commands · A channel's project · Harmonia's channels in Slack · Harmonia → Slack · Helpers · Tokens (Keychain). `slack-socket.ts` Socket Mode and the Web API, no SDK. `slack-marks.ts` status and task in a Slack channel's topic.
- `mcp.ts` the MCP endpoint (`/mcp`, Streamable HTTP) for outside apps; `senders.ts` those apps (name, logo, hashed bearer token, `senders.json`). Through a tunnel only `/mcp` answers (`PROXIED`, `server.ts`). `tunnel.ts` the sidebar's cloudflared quick tunnel (`/api/tunnel`).
- `candidate.ts` runs a pull request or branch as a second Harmonia (see below).
- `sandbox.ts` macOS sandbox profile. `voice.ts` voice notes to text. `updates.ts` over-the-air updates.
- `phones.ts` paired iPhones: the phones' own listener (off until turned on), pairing, device tokens (`devices.json`), what only the Mac may do (`macOnly`). `phone-door.ts` the TCP door in front of it, which limits what a caller without a token can use up. `phone-api.ts` the device API (`/api/mobile/…`) and which phone gets a push for what. `qr.ts` the pairing code as an SVG. `apns.ts` sends one push to Apple. `public/notify-rules.js` what notifies and in what words, for the page and (through `notify-rules.ts`) the pushes.
- `iosapp/` the iPhone app: `App/` (pairing, the web view, notifications), `Widgets/`, `Tests/`, `project.yml` (XcodeGen writes the Xcode project), `build.sh`. `swift/HarmoniaKit/` the Swift that more than one target needs; its `WebBridge.swift` is compiled into the Mac app too (`macapp/build.sh`). `docs/ios.md` says where a feature for both apps goes.
- `public/` the UI (`app.js`, `agent-page.js`, `slack-page.js`, `markdown.js`, `style.css`). `agents/` starter teammates. `docs/` brand and screenshots.

## Running
```powershell
bun server.ts          # real teammates, http://localhost:4747
bun run stub           # canned replies, no Claude runs, port 4748, data in ./data-stub
```
Real teammates need `~/.claude/agents/<id>.md` (copy `agents/*.md`) and the `claude` CLI signed in. In stub mode, the last line of a message triggers: `stub-slow`, `stub-react`, `stub-tools`, `stub-bubbles`, `stub-permission` (`stubRun`, `runner.ts`), a word `job` (starts a stub job) and `need a tool` (a tool request) (`team.ts`).

Env vars: `HARMONIA_STUB`, `HARMONIA_DATA`, `PORT` (4747), `HARMONIA_USER`, `HARMONIA_CWD`, `HARMONIA_STATUS_MINUTES` (job status interval, 5), `HARMONIA_LINGER_MINUTES`, `HARMONIA_SLACK_API`. In PowerShell, `HARMONIA_STUB=1 bun ...` does not work: set `$env:HARMONIA_STUB = "1"` first, or use `bun run stub`. If a `tests/` folder exists, `bun test` runs it.

The iPhone app builds only on a Mac with Xcode: `iosapp/build.sh --run` opens it in the Simulator, `--test unit` and `--test ui` run its tests. Without a Mac, push a branch and read the run of `ios.yml` (`gh api repos/<owner>/<repo>/actions/…`): its jobs print the compile errors at the end, and its artifacts hold the app and the pictures of a sample run.

The device API's answers are kept in `tests/fixtures/mobile-*.json`, which the Swift tests decode too, so the server and the app can't drift apart. After an intended change: `UPDATE_FIXTURES=1 bun test tests/phones-api.test.ts`, and look at the diff.

## Trying a change before it's merged

When the developer asks to try, test or run a pull request, a branch or their checkout ("let me try PR 12"), use
`candidate.ts`. Don't copy data, make worktrees or start `server.ts` by hand, and leave the installed app, its data and
the current checkout as they are. Trying a change doesn't include merging it, pushing or commenting on it.

1. Start it in the background: `bun candidate.ts pr 12` (a branch: `bun candidate.ts <branch>`; the checkout:
   `bun candidate.ts`). Add `--stub` if they want canned teammates and no Claude runs. If this checkout's
   `candidate.ts` doesn't take `pr`, update it from `main` first (ask before touching uncommitted work).
2. Check that the address it prints responds, and give them the link.
3. Read the change (`gh pr view 12`, `gh pr diff 12`) and give them a few short steps that try what's new.
4. Remind them that, without `--stub`, the teammates are real: they use their Claude plan and can change files in a
   channel's folder. The agent files and memories are shared with the installed app.
5. When they're done: `bun candidate.ts stop pr 12`, then `bun candidate.ts changes pr 12`. If anything changed, show
   it and ask before `restore`: it also undoes what their own Harmonia wrote there since the candidate started. Then
   `bun candidate.ts clean pr 12` (after any restore: `clean` deletes the snapshot).

## Conventions
- No new runtime dependencies without asking (the MCP SDK and zod are the only ones). Embed files with `import x from "./file" with { type: "file" }` and read them through the import, so the compiled binary carries them (`bun run build:windows`; `macapp/build.sh` on the Mac).
- Comments say why, in plain full sentences. User-facing strings are plain and specific.
- Commit subjects: `Area: what changed, in plain words` (`Slack: …`, `Jobs: …`, `Mozart: …`).
- `docs/` documents behaviour (`docs/settings.md` the settings and environment variables); update it in the same commit as the feature. Old `TEAM_CHAT_*` names still work (via `setting()` in `env.ts`); keep it so.

## Releases: can hurt
Every push to `main` is tagged as the next patch version (`tag.yml`) and released (`release.yml`), and installed apps update to it by themselves within 30 minutes. `[skip ci]` in the commit message prevents the tag and release. Never push to `main` to "try" something; use a branch. `windows.yml` builds and smoke-tests the Windows server on every PR. `ios.yml` builds the iPhone app, its widgets and the Mac app on every push to a branch. `release-ios.yml` adds the iPhone app to a release after the fact (`docs/releases.md`).

## Data, and what not to touch
`paths.ts`: the data folder is `~/Library/Application Support/Harmonia` (Mac), `%APPDATA%\Harmonia` (Windows), `$XDG_DATA_HOME` or `~/.local/share/Harmonia` (Linux), `./data` when run from the repo, `HARMONIA_DATA` overrides. It holds `channels.json`, `team.json`, `slack.json`, `senders.json`, `devices.json`, `attachments/`, `mozart/` and `settings.json`. Keys in `settings.json`: `teamAgentsDir`, `defaultCwd`, `clickupWorkspace`, `clickupTaskPrefix`, `updateFrom`, `updateRepo`, `updateBranch`, `autoUpdate`, `voiceLanguages`, `protectedAllow`, `protectedGuard`, `mobileOn`, `mobilePort`, `mobileTunnel`, `apnsKeyFile`, `apnsKeyId`, `apnsTeamId`.

In tests and experiments never write to the real `~/.claude` or the real data folder (set `HARMONIA_DATA` to a temp folder, and `HOME` too if `agents.ts` is involved), and never start a real `claude` run: use `HARMONIA_STUB=1`.

## Prompts are product
`chat-rules.md`, `job-rules.md`, `mozart-rules.md`, `feedback-rules.md` and `agents/*.md` are what the teammates read. A change there changes behaviour, costs tokens on every turn and breaks the prompt cache for chats; make it as short as the rule allows. Placeholders like `{{user}}` are filled in `team.ts` and `mozart.ts`.

## Platforms
Mac-only: the sandbox (`sandbox.ts`, `sandbox-exec`), Keychain tokens (elsewhere `slack.ts` writes a private file), voice notes (`macapp/transcribe.swift`), self-update (`updates.ts`) and the app shell (`macapp/`). Windows has `winapp/` (window, tray, installer) around `harmonia-server.exe`, with no sandbox, voice or self-update. The iPhone has no server of its own: `iosapp/` shows the page of the Mac it's paired with, over the phones' listener (`phones.ts`), and whatever opens a window on the Mac or changes its setup answers 403 there. Check a change to the page at a phone's width too.
