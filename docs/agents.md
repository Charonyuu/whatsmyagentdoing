# How each agent is read

[Back to README](../README.md)

No hooks, no config, no API keys needed. Every supported agent already writes its messages and tool calls to local files as it works:

- Claude Code: `~/.claude/projects/<project>/<session>.jsonl` (+ `subagents/`)
- Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. Date folders record when a chat started; discovery checks all dates and uses log modification times to find recently active chats, including months-old conversations. Inactive log contents are not read.
- Gemini CLI: `~/.gemini/tmp/<project>/chats/session-*.jsonl` (project paths from `~/.gemini/projects.json`)
- Antigravity CLI: `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`, with folders from `history.jsonl` and titles from `annotations/`. Override with `ANTIGRAVITY_HOME`. Subagents appear under their parent; Resume uses `agy --conversation`.
- Copilot CLI: `~/.copilot/session-state/<session>/events.jsonl`
- Kimi Code: `~/.kimi-code/sessions/<project>/<session>/agents/<agent>/wire.jsonl`, with names and folders from `state.json`
- DSH: `~/.dsh/sessions/<project>/<session>/session[.vN].jsonl[.zstd]`; only the latest format in a session folder is read
- Grok Build: `~/.grok/sessions/<project>/<session>/updates.jsonl`, with metadata from `summary.json`
- Cline: `~/.cline/data/sessions/<session>/<session>.json` (state, folder, title) and `<session>.messages.json`. Override with `CLINE_SESSION_DATA_DIR`, `CLINE_DATA_DIR` or `CLINE_DIR`; Resume uses `cline --id`. The old VS Code extension layout (`saoudrizwan.claude-dev/tasks`) isn't read.
- OMP: `~/.omp/agent/sessions/<project>/*.jsonl`, plus named profiles. Override with `WMAD_OMP_SESSIONS_DIR` or `--omp-dir`. Details: [OMP](omp.md).
- Pi: `~/.pi/agent/sessions/<project>/*.jsonl`. Override with `PI_CODING_AGENT_SESSION_DIR` or `PI_CODING_AGENT_DIR`; Resume uses `pi --session`.
- OpenCode: `~/.local/share/opencode/opencode.db`, sessions and messages from its `session` / `message` / `part` tables. Override with `OPENCODE_DB`.
- Hermes: `%LOCALAPPDATA%\hermes\state.db`, sessions and messages from its `sessions` / `messages` tables. Override with `HERMES_HOME`.
- OpenClaw: `~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite`, one database per agent, sessions from its `session_nodes` / `session_windows` tables, pending approvals from `~/.openclaw/state/openclaw.sqlite`. Override with `OPENCLAW_STATE_DIR` or `OPENCLAW_HOME`. OpenClaw does not mark a live turn on disk, so an open session whose transcript changed in the last 30 seconds shows as working; a long silent tool call reads idle. Gateways on PostgreSQL are not supported.

`whatsmyagentdoing` tails those files (read-only), turns the latest event into a status, and pushes it to the page over Server-Sent Events. Set `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `GEMINI_CLI_HOME` if yours live elsewhere.

Kimi Code, DSH and Grok Build use `KIMI_CODE_HOME`, `DSH_HOME` and `GROK_HOME`
respectively to override their home directories. Each native session gets its
own person; Kimi's separate agent wire files and explicitly identified DSH and
Grok subagent sessions use the existing subagent filter. These clients use
locally bundled Magpie icons in the existing badge positions, with initials
as a loading fallback. Resume buttons use `kimi --session`,
`dsh tui --resume` and `grok --resume`, respectively.

OpenCode, Hermes and OpenClaw keep their sessions in SQLite instead of a log
file per session, so they are read through Node's built-in `node:sqlite` (22.13
and newer) rather than tailed. A Node without it simply leaves these agents
out. All databases are opened read-only. Resume buttons use
`opencode --session` and `hermes --resume`; OpenClaw has no resume command.
OpenClaw keeps one database per agent under `~/.openclaw/agents/*/agent/`
(override the root with `OPENCLAW_STATE_DIR` or `OPENCLAW_HOME`).

The office legend follows the current sessions and client/subagent filters:
clients appear when present and disappear when no matching sessions remain.

Kimi's `turn.ended` / `agent.turn.ended`, DSH's `turn/end` and Grok's
`turn_completed` drive completed, interrupted and failed states. Individual
model calls, finished tools and background subtasks never mark the main turn
Done. Kimi interaction requests and DSH approval requests show Waiting for you.
Grok's persisted tool Pending state does not prove an approval wait, so it
remains Running. A reply without a terminal turn event eventually becomes
Idle, never Done merely from a timeout.

Kimi and Grok logs are replayed in full on discovery, in bounded read blocks,
then tailed incrementally. Skipping the middle would lose pending tools and
approvals. Incomplete lines and UTF-8 characters wait for the next append.

DSH's compressed logs use Node's built-in zstd decoder after a one-time
concatenated-frame check, otherwise the existing `zstd` executable on PATH.
Nothing is installed automatically. Compressed DSH logs cannot be read without either decoder;
the dashboard warns and other clients continue. DSH replays changed logs
whole, at most every 5 seconds, bounded to 32 MB of decoded data. Kimi Code and Grok Build
logs up to 32 MB are replayed whole on discovery; larger ones are read head + tail. An incomplete compressed write
preserves the last readable snapshot and is retried. Large unsupported logs
are reported rather than truncated into a misleading status.

## Answering from the office

**Settings → Answer agents from here**, or `node bin/cli.js --install-hook`, adds hooks to Claude Code (`settings.json`) and, if you use it, Codex (`~/.codex/hooks.json`; not on Windows). New sessions pick them up. Codex asks you to trust a new hook once: run `/hooks` in it. The same switch, or `--uninstall-hook`, removes them. If you installed the hook with version 0.8.6 or older, or switch Node versions, run `--install-hook` again.

When an agent asks for permission, the hook leaves the request in `~/.whatsmyagentdoing/requests` and waits for your answer. The page shows the whole request above the buttons; hidden characters are spelled out, and a request too long to show can't be allowed there.

- **Claude Code** shows its own prompt at the same time. Whichever you answer first counts. After an hour only the terminal prompt remains.
- **Codex** shows nothing while a hook runs. So the hook waits a minute at most, and only while an office page that can answer is open; then Codex asks in its own window. **Answer in the terminal** hands it back right away.
- **Claude Code subagents** work like Codex here: one running in the background can't show its prompt until the hook is done, so the hook waits a minute at most, and only while an office page that can answer is open.
- **Plans** are approved in the terminal, because that also picks what happens next.
- **`claude -p` and SDK scripts** are left alone. On Windows, Claude Code in the desktop app or an editor is too, because the hook can't tell those apart from a script there.

If the page says it can only watch, open it with `/myoffice` or `node bin/cli.js`: that hands the browser a one-time code, good until the office is stopped. A bookmark or another local page doesn't get one. With `--private` nothing can be answered from the page.

## On your phone

Needs [Tailscale](https://tailscale.com) on this computer and the phone, signed in to the same account. Turn on **Settings → Use on your phone**, open the address it shows on the phone, and enter the six-digit code (valid five minutes, five tries). **Unpair phones** signs every phone out. The office is reachable while it runs and this computer is awake. This computer needs its Tailscale IPv6 address (on by default) to be recognised.

For **Phone alerts**, subscribe to the topic shown in Settings in the ntfy app. Anyone who knows the topic name can read the alerts, so treat it like a password. An alert names the agent and links to the office's Tailscale address, nothing else. Switching alerts off and on makes a new topic. Set `WMAD_NTFY_SERVER` to use your own ntfy server.

## Which files agents changed

The same-file warning and the "while you were away" list use the file edits recorded by Claude Code, Codex, Gemini CLI, Copilot CLI, Antigravity CLI, OMP and Pi. Files changed by a shell command (`sed -i`, a formatter) aren't recorded, and the other agents' logs don't name files in a form that's read yet.

## Agent-specific limits

- Cline writes its messages after each reply, so a tool shows as Running until the next reply lands, and a follow-up prompt appears with its first reply. Its subagents keep their state only in Cline's own database, so they aren't shown.
- Logs are written per finished block, not per token, so "Writing reply" means a reply block has landed and the turn isn't over — not a live keystroke stream.
- Claude Code doesn't log permission prompts, so a tool waiting on your approval shows as "Running" until you answer (Codex and Gemini CLI do log it, so those show "Waiting for you"). The optional hook ([above](#answering-from-the-office)) fixes that: on a permission or question prompt it also writes a small marker to `~/.whatsmyagentdoing/waiting`, and the session shows "Waiting for you" until its log moves on.
- Gemini CLI writes its thoughts together with the reply, so between your prompt and its first tool call or reply it simply shows "Thinking".
- OpenCode, Hermes and OpenClaw keep their sessions in SQLite, which is read through Node's built-in `node:sqlite` (Node.js 22.13 and newer). On an older Node those agents are skipped — the rest of the dashboard is unaffected — and the CLI prints a line saying so at startup.
- The log formats aren't public APIs. If an update changes them, statuses may degrade — please open an issue.
