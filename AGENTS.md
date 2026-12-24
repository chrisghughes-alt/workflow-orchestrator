# AGENTS.md

Guidance for working in this repository in Google Antigravity (and other AGENTS.md-aware tools). See
[`CLAUDE.md`](CLAUDE.md) for Claude Code–specific development notes.

## What this is

A dual-compatible **Google Antigravity** and **Claude Code** plugin for `workflow-orchestrator`:
- the `workflow-start` pipeline engine (`skills/workflow-start/SKILL.md`), shared by both platforms;
- the `/workflow-capture` interactive workflow-authoring flow (`antigravity/skills/workflow-capture/SKILL.md`
  for Antigravity; `commands/workflow-capture.md` for Claude Code);
- the HR context watch and background Agents roster/side panel (`hooks.json`, `mcp_config.json`, and
  `antigravity/` for Antigravity; `hooks/hooks.json` and `hooks/register.tsx` for Claude Code).

## Multi-host layout

- `.antigravity-plugin/plugin.json` — Antigravity plugin manifest (`$schema`:
  `https://antigravity.google/schemas/v1/plugin.json`). There is deliberately **no** root `plugin.json`
  so neither host manifest shadows a root file.
- `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` — Claude Code plugin and
  marketplace manifests.
- `skills/workflow-start/SKILL.md` — shared pipeline engine loaded by both Antigravity and Claude Code.
- `antigravity/skills/*` — Antigravity-only slash-command skills (`workflow-capture`, `hr-watch`,
  `hr-handoff`, `hr-off`, `hr-resume`, `agent-sidebar`), loaded via
  `"skills": ["./skills", "./antigravity/skills"]` in `.antigravity-plugin/plugin.json` so Antigravity
  discovers both `workflow-start` and the Antigravity command skills while Claude Code never registers
  duplicate commands.
- `mcp_config.json` and `hooks.json` (repo root) — Antigravity stdio MCP server and lifecycle hooks
  config (ignored by Claude Code, which reads `hooks/hooks.json`).
- `antigravity/state.mjs`, `antigravity/hooks.mjs`, `antigravity/mcp-server.mjs`,
  `antigravity/ui/agents-pane.html` — zero-dependency Node.js runtime and MCP App UI for Antigravity.
- `tests/antigravity.test.mjs` — Node.js test suite covering manifests, HR state machine, lifecycle
  hooks, and the stdio MCP server.

## Rules when editing

- **Nothing private gets published.** No absolute local paths, user names, or organisation/product names
  from other repositories in any tracked file or screenshot.
- **The engine is self-contained.** `skills/workflow-start/SKILL.md` reads the *target* project's
  `docs/WORKFLOW.md` at runtime and never hard-codes another project's phases.
- **Examples stay sanitized.** Private or custom skill names are annotated as examples.
- **Tests must pass.** Run `node --test tests/antigravity.test.mjs` whenever touching
  `.antigravity-plugin/`, `mcp_config.json`, `hooks.json`, `antigravity/`, `skills/`, or `tests/`. When
  touching `hooks/`, `types/`, or `tests/sidebar.test.tsx`, also run Claude Code's checks as described
  in `CLAUDE.md`.
- **Version in three places.** A release bumps `version` in `.antigravity-plugin/plugin.json`,
  `.claude-plugin/plugin.json`, and `.claude-plugin/marketplace.json`, and adds a `CHANGELOG.md` entry.

## Local validation and installation in Antigravity

```bash
agy plugin validate ./
agy plugin install ./
agy plugin list
```
