<img src="assets/logo.svg" width="64" height="64" alt="">

# whatsmyagentdoing

**Type `/myoffice` and see what every coding agent on your machine is doing — live, in a little office.**

Who is thinking, who is running a tool, who is waiting for you, who just finished. Works with Claude Code, Codex, Gemini CLI, Antigravity CLI, Copilot CLI, OMP, Pi, Kimi Code, DeepSeek Harness, Grok Build, Cline, OpenCode, Hermes and OpenClaw. Nothing leaves your machine unless you turn on phone alerts.

**Website:** https://charonyuu.github.io/whatsmyagentdoing/

https://github.com/user-attachments/assets/d29fac22-a4d8-4cca-8252-6fd34c7ce713

| Click an agent to see what it's doing | Today's turns and tokens |
|---|---|
| ![Agent detail: status, model, folder, context and recent conversation](docs/detail.jpg) | ![Today panel: turns and tokens by agent and project](docs/today.jpg) |

<sub>Recorded with `--demo` (a made-up team), so no real sessions are shown.</sub>

## Install

**Easiest: ask your agent.** Paste this into Claude Code or Codex:

> Install the myoffice skill from https://github.com/Charonyuu/whatsmyagentdoing: clone it with `git clone --depth 1` into `~/.claude/skills/myoffice` (for Codex: `~/.codex/skills/myoffice`), check that `node --version` is 18 or newer, then tell me to start a new session and type /myoffice.

Or do it yourself:

```bash
# Claude Code
git clone --depth 1 https://github.com/Charonyuu/whatsmyagentdoing ~/.claude/skills/myoffice

# Codex
git clone --depth 1 https://github.com/Charonyuu/whatsmyagentdoing ~/.codex/skills/myoffice
```

Then type **`/myoffice`** (or just ask *"what are my agents doing?"*). The office opens in your browser.

Needs Node.js 18+ (22.13+ to include OpenCode, Hermes and OpenClaw). Nothing to `npm install` — the repo runs as cloned. Prefer no skill? `node bin/cli.js` from a clone works too.

## What you get

**The office.** Agents that are working sit at their desks: a thought bubble while thinking, code scrolling on the monitor while a tool runs, standing up and waving when they need you. Recently finished ones go off duty and wander — coffee in the pantry, the couch, ping-pong, a nap at an empty desk. They also get together and talk about what they really did: what's done, how many files changed, the first sentence of the reply. When two change the same file, they call it out. The lines are filled-in templates, so no AI is called, no tokens are used and nothing is sent to your agents. Hover anyone to see what they're on; click to open them in the side panel.

**Live status for every session:**

| Status | Meaning |
|---|---|
| Thinking | reasoning, or reading a tool result |
| Running | a tool call is in flight — shows which (`Bash: npm test`, `Edit app.ts`, `github · create_pr`) |
| Writing reply | started its answer, turn not finished yet |
| Waiting for you | asked you a question or needs approval |
| Done | turn finished, with the last reply |
| Interrupted / Error / Idle | |

**The side panel** groups sessions into **Needs you → Working → Finished**. Click one to see its model, folder, today's usage, how full its context window is, a copy button for the resume command, and its recent conversation (your messages, its replies and the tools it ran). Session titles also float above the agents in the office; turn them off in **Settings → Session titles**.

**Answer from the office (optional).** Turn on **Settings → Answer agents from here** and a Claude Code or Codex permission prompt shows up as a card: the full command, **Allow**, **Deny**, and a line to say what to do instead. Claude Code's multiple-choice questions can be answered there too. [How it works](docs/agents.md#answering-from-the-office).

**Same-file warning.** When two agents change the same file during a running turn, both get a warning with the file and the other agent's name. Works across tools: Claude Code, Codex, Gemini CLI, Copilot CLI, Antigravity CLI, OMP and Pi, whose logs say which files they change.

**While you were away.** Come back after ten minutes or more and the panel lists who needs you, who finished, their last reply and the files they changed.

**On your phone (optional).** **Settings → Use on your phone** opens the same office, with its answer cards, to your phone over [Tailscale](https://tailscale.com). Pair once with a six-digit code. **Phone alerts** sends a push through [ntfy](https://ntfy.sh) when an agent has waited 20 seconds. [Details](docs/agents.md#on-your-phone).

**Alerts.** When an agent needs you, the page can send a browser notification and play a short chime (**Settings → Sound**). A tool that runs for more than 10 minutes, or thinking that goes silent for 8, is flagged as *No progress*, so a hung command doesn't cost you an hour.

**Today.** Turns and tokens since local midnight, by agent and by project.

**2D or 3D.** **2D** is a hand-drawn canvas with no dependencies. **3D** adds real-time lighting and shadows using [Kenney](https://kenney.nl)'s CC0 models; drag to rotate, scroll to zoom. The 3D bundle only loads when you pick it.

**Scenes (3D).** Besides the office there are seven downloadable scenes: Christmas Cabin, Neon Arcade, Haunted Hollow, Pirate Cove, Café, Space Station and Castle (about 100–290 KB each). Pick one from **Settings**, run `--scene pirate`, or ask your agent. Packs are data only and are checked against a pinned SHA-256 before they're installed.

![2D office with the agent panel](docs/office.jpg)

**Pop out.** In browsers with [Document Picture-in-Picture](https://developer.chrome.com/docs/web-platform/document-picture-in-picture), the office or a compact list floats in an always-on-top window that stays in sync with the main tab. Elsewhere, **Pop out** starts a local, view-only video of the office you can float with the browser's own video PiP; no screen sharing, nothing uploaded.

**Ten languages.** English, 繁體中文, 简体中文, 日本語, 한국어, Español, Français, Deutsch, Português and Русский. It follows the language you write your prompts in, falling back to your browser's; pick one from the toolbar to override.

## Supported agents

| Agent | Read from | Resume |
|---|---|---|
| Claude Code (CLI, desktop, IDE) | `~/.claude/projects/` | `claude --resume` |
| Codex (CLI, desktop, IDE) | `~/.codex/sessions/` | `codex resume` |
| Gemini CLI | `~/.gemini/tmp/` | `gemini --resume` |
| Antigravity CLI | `~/.gemini/antigravity-cli/` | `agy --conversation` |
| Copilot CLI | `~/.copilot/session-state/` | `copilot --resume` |
| OMP (oh-my-pi) | `~/.omp/agent/sessions/` — [details](docs/omp.md) | from its log |
| Pi | `~/.pi/agent/sessions/` | `pi --session` |
| Kimi Code | `~/.kimi-code/sessions/` | `kimi --session` |
| DeepSeek Harness (DSH) | `~/.dsh/sessions/` | `dsh tui --resume` |
| Grok Build | `~/.grok/sessions/` | `grok --resume` |
| Cline (CLI, SDK) | `~/.cline/data/sessions/` | `cline --id` |
| OpenCode | `~/.local/share/opencode/opencode.db` | `opencode --session` |
| Hermes | `~/.hermes/state.db` (Windows: `%LOCALAPPDATA%\hermes`) | `hermes --resume` |
| OpenClaw | `~/.openclaw/agents/*/agent/openclaw-agent.sqlite` | — |

Their logs are only ever read. Paths, environment overrides and per-agent details: [How each agent is read](docs/agents.md). Sessions seen by a local Magpie gateway can be added too: [Magpie](docs/magpie.md). The Google Antigravity desktop app keeps its conversations in an undocumented binary store and isn't supported yet; its `agy` CLI is.

## Options

```
-p, --port <n>    Port (default 4545; next free one if taken)
--hours <n>       Sessions active in the last n hours (default 24)
--omp-dir <path>  OMP sessions root, or a directory passed to omp --session-dir
--no-open         Don't open the browser
--private         Hide prompts, replies and titles — status only (screen-share safe)
--json            Print one snapshot as JSON and exit
--report          Print a Markdown report of the last 7 days per project and exit
--days <n>        Days the report covers, today included (default 7)
--demo            Show a made-up team instead of your sessions (screenshots, trying it out)
--stop            Stop a running dashboard (or say /myoffice stop)
--update          git pull the latest version and restart (or say /myoffice update)
--scenes          List 3D scenes, installed and downloadable
--scene <id>      Download a scene if needed and open the office in it
--install-hook    Optional: add Claude Code and Codex hooks, to see and answer permission prompts here
--uninstall-hook  Remove those hooks again
```

Running it again while it's up just reopens the tab.

**Updates:** it keeps itself up to date. The page checks this repo's `package.json` about every half hour; when a newer version is out it runs `git pull --ff-only` in the install folder and restarts the dashboard. If that pull fails (say you changed files in the clone), an **Update** button stays on the page instead. `--update` or `/myoffice update` does the same from the command line. Set `WMAD_NO_UPDATE_CHECK=1` to turn checking and updating off.

## Daily report

`--report` prints what your agents did over the last days, one table per day:

```
node bin/cli.js --report             # the last 7 days, today included
node bin/cli.js --report --days 1    # today only
node bin/cli.js --report --json      # the same data as JSON
node bin/cli.js --report --private   # leave out session titles
```

Each project row shows active time, turns, tokens, sessions, agents and up to three session titles. **Active** counts the minutes in which a session logged events no more than five minutes apart; parallel sessions in the same project count each minute once. Turns and tokens are counted for the agents whose logs record them (Claude Code, Codex, Antigravity); the report reads each log touched in the period whole, so it can take a few seconds with large histories.

## Privacy

Nothing leaves your machine by default. The server binds to `127.0.0.1` only and rejects requests that aren't addressed to localhost. It tails the agents' own log files read-only and pushes statuses to the page over Server-Sent Events. No runtime dependencies — read `src/` in five minutes. With `--private`, prompts, replies and titles never reach the page.

The office shows session titles (or the start of your prompt when there is no title), file names and bits of replies as chatter. Before you share or record your screen, turn off **Office chatter** in Settings, or start with `--private`.

Three things go further, each off until you turn it on in **Settings**:

- **Answer agents from here** adds a hook to your Claude Code settings and `~/.codex/hooks.json`. Only a page opened by the command itself can answer; other pages and other sites can't.
- **Use on your phone** also listens on this computer's Tailscale address, never on Wi-Fi or the internet. Everything there needs a paired phone. A paired phone can read what the page shows and answer requests, but can't change settings.
- **Phone alerts** send one line, such as "Claude Code is waiting for you", to ntfy.sh under a random topic name, with the Tailscale address of your office as its link if phone access is on. Never the project, the command or the conversation.

## Limits

- Logs are written per finished block, not per token, so "Writing reply" means a reply block has landed — not a live keystroke stream.
- Claude Code doesn't log permission prompts, so a tool waiting on your approval shows as "Running" until you answer. Turning on **Settings → Answer agents from here** (or `node bin/cli.js --install-hook`) fixes this ([details](docs/agents.md#answering-from-the-office)).
- The log formats aren't public APIs. If an update changes them, statuses may degrade — please open an issue.

## Contributing

PRs are welcome — several agents and languages here came from the community. See [Development checks](docs/development.md) for the test commands.

## License

MIT. 3D models in `assets/kenney/` are by [Kenney](https://kenney.nl), released under CC0 (see the license files there).
