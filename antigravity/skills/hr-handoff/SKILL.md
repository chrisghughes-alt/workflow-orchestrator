---
name: hr-handoff
description: Write an HR hand-off file right now (arming the default folder if off, and refreshing if stale) so a fresh conversation can resume seamlessly.
disable-model-invocation: true
---

# Immediate HR Hand-off (`/hr-handoff`)

Execute an immediate HR hand-off for the active workspace:

1. Call the `hr_handoff` MCP tool from `workflow-orchestrator` (`workflow-orchestrator_orchestrator`) with `workspaceRoot` set to the current workspace root.
2. Inspect the tool response:
   - If the response indicates a hand-off was **requested** (no hand-off exists yet, or the previous one was stale), immediately write the hand-off file to `<runFolder>/handoffs/orchestrator-handoff-YYYYMMDD-HHMM.md` (using the current local timestamp):
     - Include current goal/plan, decisions and rulings made, active background subagents/tasks and artifacts on disk.
     - If a `workflowDoc` is configured on the watch, also update `<runFolder>/orchestrator-state.md` and satisfy any hand-off duties required by that workflow document.
     - End the hand-off file with two mandatory sections in this exact order:
       1. `## Phases run so far` (one line per distinct phase: what was done, what it produced, what approval it waited on; carry any earlier hand-off's lines forward).
       2. `## Next three actions` (concrete next steps for the successor session).
     - Call `hr_status` after writing the file so the watch marks the new hand-off `ready`.
   - If `hr_handoff` reports that a fresh hand-off is **already ready**, do not rewrite it unless the user explicitly asked to overwrite it.
3. Tell the user the exact hand-off file path and note that opening a **new conversation** in this workspace will automatically inject the successor resume prompt via `SessionStart` (or they can click **Resume in New Chat** in the Agents & HR side panel, or run `/hr-resume` in any session).
