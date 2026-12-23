---
name: hr-watch
description: Arm or update the HR context watch on a run folder so the session writes a hand-off file when context reaches the threshold.
argument-hint: "[<folder>] [nudge|auto] [threshold=<1-100>] [doc=<workflowDoc>]"
disable-model-invocation: true
---

# Arm the HR Context Watch (`/hr-watch`)

Parse any arguments following `/hr-watch` in the user's message and call the `hr_watch` MCP tool exposed by `workflow-orchestrator` (`workflow-orchestrator_orchestrator`):

1. **Arguments (all optional):**
   - `<folder>`: Absolute path to the run folder where `<folder>/handoffs/` lives. If omitted, pass no `runFolder` (defaults to `<workspaceRoot>/.runs/hr` when off, or preserves the active folder when already armed). If the user gave a relative path, resolve it to an absolute path under the active workspace root first.
   - `nudge` or `auto` (or `mode=nudge` / `mode=auto`): Watch mode (`nudge` by default).
   - Bare integer after the mode word or `threshold=<1-100>`: Context percentage threshold (default `50`).
   - `doc=<path>`: Optional workflow document path (`workflowDoc`). Resolve to an absolute path if given relative to the workspace root.
   - Always pass `workspaceRoot` set to the active repository/workspace root path.
2. **Report:** Reply concisely with the exact confirmation string returned by `hr_watch` (for example, `HR armed on /path/to/.runs/hr (nudge, 50%)`).
