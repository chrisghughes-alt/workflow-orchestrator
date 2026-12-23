---
name: hr-resume
description: Manually resume work in the current conversation from the latest HR hand-off file for this workspace.
disable-model-invocation: true
---

# Resume from HR Hand-off (`/hr-resume`)

Use this skill when starting or continuing a conversation and you want to pick up explicitly from an HR hand-off file (for example, if `SessionStart` already re-armed the watch or if you want to resume from a specific `.runs/<name>/handoffs/` file):

1. Call `hr_status` from `workflow-orchestrator` (`workflow-orchestrator_orchestrator`) with `workspaceRoot` set to the current workspace root.
2. Locate the hand-off file:
   - If the user passed an explicit file or run folder path after `/hr-resume`, use that file (or the newest `.md` file in `<folder>/handoffs/`).
   - Otherwise, if `hr_status` includes a `handoffPath` on disk, use it.
   - Otherwise, search `<workspaceRoot>/.runs/*/handoffs/*.md` and pick the newest hand-off (if multiple run folders exist and it is ambiguous, use `ask_question` to confirm which run to resume).
3. Read the hand-off file in full (plus `<runFolder>/orchestrator-state.md` and `workflowDoc` if configured).
4. Re-arm `hr_watch` with the same `runFolder`, `mode`, `threshold`, and `workflowDoc` (and if `workflowDoc` uses a scheduled heartbeat trigger, check `list_triggers` and re-create it with `create_trigger` only if missing).
5. Continue directly from the hand-off's **Next three actions** section.
