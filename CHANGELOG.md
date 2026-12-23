# Changelog

All notable changes to this project are documented here. This project adheres to
[Semantic Versioning](https://semver.org/).

## [2.5.0] — 2026-12-22

### Added
- Native **Google Antigravity** compatibility alongside Claude Code in the same repository:
  - `.antigravity-plugin/plugin.json` manifest, `assets/logo.svg`, `mcp_config.json`, and root `hooks.json`
    (leaving `.claude-plugin/` and `hooks/hooks.json` + `hooks/register.tsx` intact for Claude Code).
  - Antigravity slash-command skills under `antigravity/skills/`: `/workflow-capture`, `/hr-watch`,
    `/hr-handoff`, `/hr-off`, `/hr-resume`, and `/agent-sidebar` (loaded only by Antigravity so Claude
    Code never sees duplicate commands).
  - Zero-dependency Node.js stdio MCP server (`antigravity/mcp-server.mjs`) exposing `agents`,
    `hr_watch`, `hr_off`, `hr_handoff`, and `hr_status`, paired with an interactive **Agents & HR** MCP
    App side panel (`antigravity/ui/agents-pane.html`) for the Antigravity App.
  - Antigravity lifecycle hook runner (`antigravity/hooks.mjs`) tracking `invoke_subagent`,
    `send_message`, `manage_subagents`, and `swarm` activity, nudging for an HR hand-off at the
    configured context threshold via `Stop`, and automatically injecting the `[HR] Successor start…`
    resume prompt on `SessionStart` when a new conversation opens in the same workspace.
  - `examples/Antigravity-Agent-Fleet-WORKFLOW.md` fleet template and `tests/antigravity.test.mjs`
    automated test suite.

### Fixed before release (code review of the Antigravity module)
- `/hr-handoff` sees the hand-off written in the same turn; the turn that writes a hand-off no longer
  counts as work since it, so a fresh hand-off is not called stale five minutes later.
- The watch belongs to the conversation that armed it: a subagent or a second chat in the workspace is
  not measured or nudged, and a subagent's start is not handed the successor prompt.
- Re-arming in the conversation that wrote the hand-off (`/hr-resume`) asks again once the context has
  grown ten points, instead of waiting for a drop that an Antigravity conversation never has.
- The gauge keeps the last reported token count when a read finds none, marks a file-size guess as an
  estimate, and reads `file://` transcript paths with spaces or a Windows drive.
- `state.json` is written under a lock and only when something changed; hooks and the MCP server agree
  on the data folder; a tool call lands in the bucket the hooks use; the side panel stays on its own
  workspace; an unusable `workspaceRoot` is refused before any folder is made.
- The agents roster records failed kills, sends and swarm adds as failures, resolves spawns whose tool
  call has no id, limits swarm kill and model changes to that swarm, marks finished subagents done,
  and starts clean in a new conversation.
- The MCP server answers a request that throws; the manifest lists `./skills` so `/workflow-start`
  loads in Antigravity; "Resume in New Chat" sends `/hr-resume` instead of a second copy of the prompt.

### Changed
- `skills/workflow-start/SKILL.md` notes Antigravity's tool equivalents (`view_file` / `read_file`,
  `ask_question`, `lookup_skill`) alongside Claude Code's (`Read`, `AskUserQuestion`).

## [2.4.0] — 2026-11-12

### Changed
- The context watch treats an old hand-off as stale: more than 5 minutes old, with at least one turn
  finished since it was written. The header shows `HR ready (stale)` and a toast says that
  `/hr-handoff` writes a fresh one. `/hr-handoff`, and switching a ready watch to auto, ask for a
  fresh hand-off before clearing instead of clearing on the old one. Typing `/clear` yourself still
  resumes from the old one.

## [2.3.0] — 2026-11-12

### Added
- `/hr-handoff`: a manual hand-off. It makes sure a hand-off file is written, asking the model for
  one if not, then runs `/clear` and sends the resume prompt, once, whatever the watch's mode and
  the gauge. With no watch on it arms the default one first; the watch keeps its mode afterwards.

### Changed
- The README leads with what each command is for and a walkthrough for building a first workflow,
  then short "what to try next" scenarios. The agent-install block sits under Install, the context
  watch's use is three numbered steps, and its advanced detail is folded. Everything else is under
  a Reference heading, unchanged.

## [2.2.1] — 2026-11-06

### Fixed
- The hand-off request and the resume prompt build their paths with the run folder's own separator,
  so a macOS or Linux run folder no longer gets backslashes in its hand-off path.
- `/workflow-capture` Stage 0: the resume prompt's hand-off is the primary record only when that file
  is still in the chosen folder, and an older hand-off from the same run still counts when only its
  last phase line was rewritten in the next hand-off.
- The fleet example no longer says the watch stays off after a person's `/clear` in nudge mode (the
  plugin has re-armed it since 2.1.0), and says that a bare `/hr-watch` keeps the folder, document
  and threshold only while a watch is on.

## [2.2.0] — 2026-11-06

### Added
- Every hand-off request asks for a "Phases run so far" section before "Next three actions", one
  line per phase, carried forward from the previous hand-off.
- `/workflow-capture` reads the context watch's hand-offs (Stage 0) before the in-context pass, so
  a run the watch cleared can still be captured whole.

### Changed
- A watch armed without a workflow document now gets the generic hand-off request and resume
  prompt. A fleet run, or any run with a workflow document, should pass it (`doc=` on `/hr-watch`,
  or `workflowDoc` on `hr_watch`) so the hand-off and resume keep that document's duties.

### Fixed
- With no workflow document, the hand-off request and the resume prompt no longer name the
  run-state file, its "how to resume" section or the heartbeat cron. Those are fleet conventions
  the fleet example describes; a successor in a project without them was told to look for things
  that did not exist.

## [2.1.1] — 2026-11-04

### Fixed
- `/hr-watch` or `hr_watch` with no folder, while a watch is on, keeps that watch's folder and
  workflow document and changes only the mode, threshold or document given. It no longer re-points
  the watch at `<repo>/.runs/hr`. The watch also keeps its place in a hand-off, so switching modes
  after the nudge does not nudge again. A folder given still re-points the watch, and with no watch
  on a bare call still uses the defaults.
- A watch waiting for your `/clear` (the hand-off written, nudge mode) that you switch to auto now
  clears and resumes by itself, once.

## [2.1.0] — 2026-11-03

### Added
- `/hr-watch` and `hr_watch` work with no arguments: the run folder defaults to `<repo>/.runs/hr`
  (its `handoffs` folder is created when missing), the mode to `nudge` and the threshold to 50%.
  `/hr-watch auto` arms the default folder in auto mode; `/hr-watch <folder> …` works as before.
- In nudge mode the plugin now sends the resume prompt after you run /clear, the same one auto mode
  sends, and re-arms the watch. `/hr-off` before the clear means no resume prompt.

### Changed
- The nudge names the hand-off's closing section: it ends with a section headed "Next three actions".
- The tool and command descriptions are rewritten to say what is watched (the main session's
  context gauge, read once a second) and what the run folder is for (where the hand-off lands).

## [2.0.1] — 2026-11-03

### Fixed
- A failed write of the sidebar's own records no longer fails the `tool.call`, `agent.spawn`,
  `turn.step` or `turn.complete` hook; each calls `next(e)` once and returns its result.
- `hr_watch` and `/hr-watch` refuse a `runFolder` or `workflowDoc` that is relative, over 1024
  characters or carries control characters, and a `workflowDoc` that is not on disk, before either
  path can reach a prompt.

### Changed
- README rebuilt around the two things the plugin does — agent management views and pipeline
  enforcement, usable alone or together — with an "HR for AI" section on context cycling and
  screenshots under `docs/images/`.
- The repository's `CLAUDE.md` describes the 2.0 layout (skill, command, hooks module, tests).

## [2.0.0] — 2026-11-03

### Added
- Fleet mechanics for running a workflow across named background agents, merged in from the separate
  agent-sidebar plugin so one install carries the engine and the mechanics.
- Agents side pane: one row per background agent with its model (glyph, text tag and colour), activity,
  elapsed time, tokens in and out, and context size, plus a `⚠ silent` marker once a running agent has
  been quiet for ten minutes. It opens by itself when the first background agent appears, never at
  session start; `/agent-sidebar` opens it on demand.
- Context gauge: the pane header shows `ctx used N%` for the main session.
- Tools the model can call: `mcp__workflow-orchestrator__agents` (the roster as JSON),
  `mcp__workflow-orchestrator__hr_watch({ runFolder, mode?, threshold?, workflowDoc? })` and
  `mcp__workflow-orchestrator__hr_off()`.
- Commands for the person: `/hr-watch <folder> [nudge|auto] [key=value …]` (keys `mode`, `threshold`,
  `doc`) and `/hr-off`.
- Context watch, off until armed: at the threshold (default 50% of context used) it asks the model for a
  handoff file and a run-state update. In `nudge` mode (the default) it then waits for the person to run
  `/clear` and the resume prompt; in `auto` mode it runs `/clear` itself and submits a resume prompt
  that names the handoff, the run-state file and the workflow document.
- `workflow-start` skill: the engine's instructions as a skill, so a background agent can run the
  engine through its Skill tool.
- `examples/Native-Agent-Fleet-WORKFLOW.md`: a generic fleet workflow with `<slot: …>` placeholders for
  what each repository supplies.
- README sections on the fleet mechanics, loading the plugin, and what a repository must provide.

### Changed
- **Breaking:** the plugin now registers hooks and tools. Its tool names start
  `mcp__workflow-orchestrator__`.
- The `/workflow-start` command file is gone. The engine is the `workflow-start` skill, invoked the
  same way, so it is listed once; the engine's behaviour is unchanged.
- The reply after arming the context watch always states the mode and threshold, for example
  `HR armed on <folder> (nudge, 50%)`, and appends `, doc <path>` when a workflow document was given.
- The `/workflow-capture` command and the `workflow-start` skill carry YAML frontmatter (`description`,
  and `argument-hint` on the skill, which takes arguments).

## [1.2.0] — 2026-06-08

### Added
- Workflow-fit suggestion on `/workflow-start`: when a run ends and the user forced deviations from the
  written pipeline, the engine surfaces an unintrusive, easily-dismissed suggestion to adjust the started
  workflow file — a plain one-liner for minor deviations, or a dismissible prompt (Update inline / use
  `/workflow-capture` / No thanks) when friction was repeated, a deviation was major, or frustration was
  voiced. Clean runs stay silent.

## [1.1.0] — 2026-06-08

### Added
- `/workflow-capture` command: reviews the current session and interactively authors a project
  `docs/WORKFLOW.md` (or a named `docs/<slug>-WORKFLOW.md`) for `/workflow-start` to execute.
- `--file <path>` selector on `/workflow-start`: run any named workflow file in a project; defaults to
  `docs/WORKFLOW.md` when omitted.

## [1.0.0] — 2026-06-07

### Added
- Initial release of the `workflow-orchestrator` plugin and its single-plugin marketplace.
- `/workflow-start` command: a project-agnostic pipeline orchestrator that drives a project's
  `docs/WORKFLOW.md` in order with binding gates and per-phase output checks.
- Authoring guide (`docs/authoring-workflows.md`).
- Examples: a generic minimal pipeline plus two real, sanitized pipelines (5-phase and 13-phase).
