---
name: agent-sidebar
description: Open the Agents & HR side panel in the Antigravity App and summarize active background subagents and HR context-watch status.
disable-model-invocation: true
---

# Agents & HR Side Panel (`/agent-sidebar`)

1. If any background subagents were spawned in this session, optionally call `manage_subagents` with `Action: "list"` first so the plugin hook captures their latest live states and tool details.
2. Call the `agents` MCP tool from `workflow-orchestrator` (`workflow-orchestrator_orchestrator`) with `workspaceRoot` set to the current workspace root:
   - In the **Antigravity App**, calling `agents` automatically opens or updates the interactive **Agents & HR** side panel (`aux_pane`).
   - In the **Antigravity CLI (`agy`)** or **IDE extensions**, summarize the returned JSON roster (name, model, status, activity, elapsed time) and current HR watch status in a compact Markdown table (and note that CLI users can also press `/agents` for the built-in TUI subagent manager).
