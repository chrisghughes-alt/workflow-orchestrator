# workflow-orchestrator

A plugin for **Claude Code** and **Google Antigravity** for running complicated workflows in
long-running agent sessions.

It has three parts. Use any one alone, or all together:

- **Workflows.** You write down your process once, as phases in `docs/WORKFLOW.md`. The agent then
  follows it phase by phase and stops wherever you said it needs your approval.
- **The Agents pane.** A side pane that lists every background agent and what it is doing (a TUI/App
  dock pane in Claude Code; an interactive **Agents & HR** MCP App side panel in the Antigravity App,
  complementing Antigravity's built-in Subagents panel).
- **The context watch** ("HR"). When a long session's context fills up, it has the agent write a
  hand-off file, so a fresh context can carry on from it automatically.

---

## Install

### Google Antigravity

Clone this repository and install it into your Antigravity profile with the `agy` CLI (works across the
Antigravity App, Antigravity CLI, and IDE extensions):

```bash
git clone https://github.com/chrisghughes-alt/workflow-orchestrator.git
agy plugin install ./workflow-orchestrator
agy plugin list
```

Or load it for a single repository by copying or cloning into `.agents/plugins/workflow-orchestrator`
at your project root.

<details>
<summary>Have an Antigravity agent install and verify it</summary>

```text
Install and verify the workflow-orchestrator Antigravity plugin. Follow these steps in order.

1. Clone https://github.com/chrisghughes-alt/workflow-orchestrator (if not already present) and run:
   agy plugin install </path/to/workflow-orchestrator>
2. Run: agy plugin list --json and confirm "workflow-orchestrator" is installed and enabled.
3. In a fresh turn or session, call the workflow-orchestrator MCP tool `agents` and expect a JSON array
   (in the Antigravity App, confirm the "Agents & HR" side panel opens).
4. Confirm `/workflow-start`, `/workflow-capture`, `/hr-watch`, `/hr-handoff`, `/hr-resume`, `/hr-off`,
   and `/agent-sidebar` are available as skills.
5. Report the result of each check to the user.

Only if this repository will run fleet workflows, also do the following:

6. Copy examples/Antigravity-Agent-Fleet-WORKFLOW.md from the plugin to docs/<name>-WORKFLOW.md in this
   repository. Fill every <slot: ...> placeholder with this repository's own details; ask the user for
   any you cannot find.
7. Add .runs/ to this repository's .gitignore.
```

</details>

### Claude Code

```text
/plugin marketplace add chrisghughes-alt/workflow-orchestrator
/plugin install workflow-orchestrator
```

On Claude Code 2.1.275 or later, one line does both:

```text
/plugin install workflow-orchestrator --marketplace chrisghughes-alt/workflow-orchestrator
```

<details>
<summary>Have a Claude Code agent install and verify it</summary>

```text
Install and verify the workflow-orchestrator Claude Code plugin. Follow these steps in order.

1. Run: /plugin marketplace add chrisghughes-alt/workflow-orchestrator
2. Run: /plugin install workflow-orchestrator
3. Check the pane: start a trivial background agent (for example, one that replies "ok" and ends).
   Confirm the Agents pane opened and lists that agent.
4. Check the skill: confirm workflow-orchestrator:workflow-start appears exactly once in the skill
   list. If it appears twice, the plugin is loaded twice; stop and tell the user.
5. Check the tools: call mcp__workflow-orchestrator__agents. Expect a JSON array.
6. Report the result of each check to the user.

Only if this repository will run fleet workflows, also do the following:

7. Copy examples/Native-Agent-Fleet-WORKFLOW.md from the plugin to docs/<name>-WORKFLOW.md in this
   repository. Fill every <slot: ...> placeholder with this repository's own details; ask the user
   for any you cannot find.
8. Add .runs/ to this repository's .gitignore.
9. At the start of each run, call mcp__workflow-orchestrator__hr_watch with runFolder set to the
   absolute path of <repo>/.runs/<run-name> (create it first, with a handoffs/ subfolder), mode set
   to nudge or auto as the user chooses, and workflowDoc set to the absolute path of
   docs/<name>-WORKFLOW.md. For an ordinary session with no fleet, call it with no arguments.
10. At the end of each run, call mcp__workflow-orchestrator__hr_off.

Do not:
- Edit the user's settings files without asking first.
- Load the plugin through both the marketplace and CLAUDE_CODE_PLUGIN_DIRS at once. Every command,
  tool and pane would appear twice.
```

</details>

---

## Commands at a glance

| Command | Type it when |
|---|---|
| `/workflow-capture` | You have just finished a piece of work you would want to repeat. It turns the session into a workflow file. |
| `/workflow-start <what you want done>` | You want the agent to do a piece of work by following your workflow file. |
| `/hr-watch` | You are starting a long session and want a hand-off written before the context fills. |
| `/hr-handoff` | You want that hand-off written right now so a fresh context can pick up immediately. |
| `/hr-resume` | *(Antigravity)* You want to manually resume from the latest HR hand-off in the current session (starting a new conversation in the same workspace also auto-resumes via `SessionStart`). |
| `/hr-off` | You want the context watch off. |
| `/agent-sidebar` | You want the Agents pane open. |

---

## Build your first workflow

You do not write the workflow file by hand. You do the work once, and the plugin writes the file from
what happened.

1. **Do a piece of work with Claude the way you normally would.** For example: plan a small feature,
   build it, review it, commit it.
2. **At the end, in the same session, type `/workflow-capture`.** It lists the phases it saw, what each
   one produced and where you gave approval. It walks you through them one at a time so you can
   confirm or change each, then writes `docs/WORKFLOW.md`.
3. **Next time, type `/workflow-start` and say what you want done:**

   ```text
   /workflow-start add a CSV export to the reports page
   ```

Claude now runs your phases in order. A phase must produce its output before the next one starts, and
at each approval point Claude stops and waits for an explicit yes.

![The engine stopped at a consent gate](docs/images/pipeline-gate.png)

There are two other ways to get a workflow file: run `/workflow-start` in a project that has none and it
offers to write a starter, or copy [`examples/minimal-WORKFLOW.md`](examples/minimal-WORKFLOW.md). See
[Getting a workflow](#getting-a-workflow).

---

## What to try next

- **"My session loses the thread when its context fills up."** Type `/hr-watch` once at the start. At
  50% of the context used, Claude is asked to write a hand-off file. When the pane header shows
  `HR ready`, type `/clear`, and the fresh context picks up from the hand-off. To do it sooner, or
  without typing `/clear`, use `/hr-handoff`. More in
  [HR for AI](#hr-for-ai--context-cycling-without-losing-the-thread).
- **"I want to see what my background agents are doing."** There is nothing to type. The pane opens the
  first time a background agent starts. More in [Agent management views](#agent-management-views).
- **"I want a team of agents to run a workflow while I am away."** Start from the fleet template. More
  in [Together](#together-running-a-workflow-across-a-fleet).

---

## Reference

Everything below is detail, one part at a time. You do not need to read it to get started.

---

## Agent management views

Install the plugin and start any background agent. The Agents pane opens by itself the first time a
background agent appears. It never opens at session start, and `/agent-sidebar` opens it on demand.

![The Agents pane with four background agents, each showing its model, activity, elapsed time, tokens and context](docs/images/fleet-at-work.png)

Each row shows:

- the agent's model as a glyph, a text tag and a colour, so you never have to tell models apart by
  colour alone;
- what the agent is doing now, and how long it has run;
- tokens in and out, and its context size;
- `⚠ silent` and the quiet time, once a running agent has gone ten minutes with no model request or
  tool call.

Click a row to view that agent. The header shows `ctx used N%`, the share of the main session's context
window in use, and the state of the context watch when it is armed.

The model can read the same roster through a tool:

| Tool | What it does |
|---|---|
| `mcp__workflow-orchestrator__agents` | Returns the roster as JSON: one row per agent with name, model, status, activity, tokens in and out, context size and timestamps. |

---

## Pipeline enforcement

The `workflow-start` skill reads your project's `docs/WORKFLOW.md` and drives its phases in order. You
call it like a command:

```text
/workflow-start add a CSV export to the reports page
```

For each phase, the engine reads the phase's **Orchestrator directives** and runs this loop:
`Condition → Pre → Invoke → Suppress → Post → Output → Gate → Route`. Four rules hold throughout:

1. Phases run in the order the workflow defines.
2. A phase that declares an output must produce it before the engine moves on.
3. A consent gate needs an explicit yes. "Looks good" is not consent.
4. When an invoked skill tries to decide what happens next, the engine's plan wins and control comes
   back to it.

The engine knows nothing about any one project. Your `docs/WORKFLOW.md` names the phases, the skills
they invoke, the files they produce and the gates they enforce. The plugin supplies only the discipline
to run that pipeline faithfully.

**Why "orchestrator".** A phase can invoke any command, skill or agent you already use, so you can chain
them into one master workflow. The engine holds that chain together: each invoked piece does its job and
hands control back, instead of deciding what happens next and running off with your pipeline. The
examples show this best.

### Getting a workflow

You rarely need to start from a blank page. There are three ways in, and none of them invents a pipeline
silently or borrows another project's phases:

- **Capture a session.** Run `/workflow-capture` at the end of a session you would want to repeat. It
  reviews the session and proposes the phases, what each invoked, what it produced and where approvals
  happened. It can also read your `CLAUDE.md`, `docs/` and Claude memories so the result matches your
  real conventions. It then walks you through each phase so you confirm or edit its `Invoke`, `Output`,
  `Gate` and `Route`, and only then writes a runnable `docs/WORKFLOW.md`. It works even on a run you
  drove by hand without `/workflow-start`. It reads the context watch's hand-offs first, so a run the
  watch cleared can still be captured whole.
- **Let the engine scaffold one.** Run `/workflow-start` in a project with no `docs/WORKFLOW.md`, and it
  offers to write a starter for you to customize.
- **Copy an example.** Start from [`examples/minimal-WORKFLOW.md`](examples/minimal-WORKFLOW.md). The
  [`examples/`](examples/) folder also holds a compact 5-phase pipeline, an elaborate 13-phase pipeline
  (both real and sanitized), and a fleet template for named background agents.

### Several workflows in one project

The default file is `docs/WORKFLOW.md`. Name extra workflows `docs/<slug>-WORKFLOW.md` and pick one with
a leading `--file` argument:

```text
/workflow-start --file docs/release-WORKFLOW.md cut the release
```

### Keeping the workflow in step with how you work

If you force changes during a run, such as skipping a phase, reordering, or overriding a gate, the engine
offers at the end to fold them back into the workflow file. Small drift gets a one-line note. Bigger
friction gets a short prompt: update inline, hand off to `/workflow-capture`, or dismiss. A clean run
says nothing.

---

## HR for AI — context cycling without losing the thread

A long-running session fills its context. Automatic compaction then blurs what it knew. A hand-off
written to disk, followed by a fresh context that reads it, keeps the thread better. The context watch
(shown as "HR" in the pane header) does that for you.

**What it watches.** The watch reads the main session's context gauge, the `ctx used N%` in the pane
header, once a second. It watches only the session that armed it, and it is off until armed. The run
folder is where the hand-off lands. The plugin looks in that folder only to see the hand-off file
appear, which is its proof that the hand-off is written.

**How to use it.**

1. **Type `/hr-watch` once.** With no arguments it uses the folder `<repo>/.runs/hr/` (created when
   needed), nudge mode, and a 50% threshold.

2. **At 50%, the plugin asks the model for a hand-off.** The request tells the model where to write the
   hand-off file and that the file ends with two sections, **Phases run so far** and, last,
   **Next three actions**. The header then shows `HR nudged`.

   ![The pane header after the nudge: HR nudged beside the context gauge, with four agents listed](docs/images/hr-nudged.png)

   ![The plugin's hand-off request arriving in the conversation as a prompt from the plugin, after the arming reply](docs/images/hr-handoff.png)

3. **When the header shows `HR ready`, start a fresh context:**
   - **In Claude Code:** type `/clear` (or in `auto` mode the plugin runs `/clear` for you). The plugin
     puts a resume prompt in front of the new context, and the new context continues from the
     hand-off's "Next three actions".
   - **In Google Antigravity:** open a **new conversation** in the same workspace (or click **Resume in
     New Chat** in the **Agents & HR** side panel). The plugin's `SessionStart` hook automatically
     injects the `[HR] Successor start…` resume prompt into the new session and re-arms the watch (you
     can also run `/hr-resume` manually in any conversation).

   ![A fresh context whose first prompt is the plugin's resume message, with the same four agents still in the pane](docs/images/hr-resumed.png)

To hand off before the threshold, or to skip typing `/clear`, type `/hr-handoff`. It asks for the
hand-off if none is written yet, then clears and resumes for you, this once.

If you keep working after the hand-off is written, it goes stale: more than 5 minutes old, with at
least one turn finished since. The header then shows `HR ready (stale)`. `/hr-handoff`, and switching
the watch to auto, ask for a fresh hand-off before clearing. Typing `/clear` yourself still resumes
from the old one.

### Advanced

<details>
<summary>Auto mode, the tools and commands in full, paths, and what <code>/clear</code> resets</summary>

#### Auto mode

In `auto` mode the plugin does not wait for you. When the hand-off file appears, it runs `/clear` itself
and submits a resume prompt. When a workflow document was given, the prompt names the hand-off file,
the run-state file and that document. It tells the new context to re-create the heartbeat cron only if
it is gone, to call `hr_watch` again with the same arguments, and to continue from the hand-off's
"Next three actions". Without a workflow document, the prompt names only the hand-off file, and the new
context calls `hr_watch` again with the same run folder, mode and threshold and continues from
"Next three actions". Use this for a long run with nobody at the keyboard. Use the default, `nudge`,
when you are at the keyboard and want to read the hand-off first.

#### Tools and commands

| Tool or command | What it does |
|---|---|
| `mcp__workflow-orchestrator__hr_watch({ runFolder?, mode?, threshold?, workflowDoc? })` | Arms the watch. `runFolder` is where the hand-off lands, default `<repo>/.runs/hr`. Left out while a watch is on, the watch keeps its folder and document and only the other arguments given change. `mode` is `nudge` (default, waits for you to `/clear`) or `auto` (clears and resumes by itself). `threshold` is the percent of context used, a whole number from 1 to 100, default 50. `workflowDoc` is a document the new context should read after the hand-off; optional. |
| `mcp__workflow-orchestrator__hr_off()` | Turns the watch off. |
| `/hr-watch [<folder>] [nudge\|auto] [key=value …]` | Arms the watch from the prompt. With no folder and no watch on, it uses the defaults above. With no folder while a watch is on, it changes only what you typed: `/hr-watch auto` mid-run switches that same run to auto mode. The keys are `mode`, `threshold` and `doc`. A bare threshold right after the mode word also works. |
| `/hr-off` | Turns the watch off. |
| `/hr-handoff` | Hands off now, once, whatever the mode and the gauge. If a hand-off file is already written (the header shows `HR ready`), the plugin runs `/clear` and sends the resume prompt. If not, it asks the model for the hand-off first, then clears and resumes when the file appears. With no watch on, it arms the default one first. The watch keeps its mode afterwards. If that hand-off is stale (over 5 minutes old, with a turn finished since), it is rewritten first. |
| `/agent-sidebar` | Opens the Agents pane. |

The reply always states the mode and threshold, for example `HR armed on <folder> (nudge, 50%)`. When a
workflow document was given, it adds `, doc <path>`.

#### Paths

The hand-off request asks the model to write the hand-off to
`<run folder>/handoffs/orchestrator-handoff-YYYYMMDD-HHMM.md` and end its turn. When a workflow
document was given, it also asks the model to update `<run folder>/orchestrator-state.md` and do
whatever the workflow document requires at a hand-off.

A folder or document you give must be an absolute path and must exist; only the default folder is
created for you. A path over 1024 characters or with control characters in it is refused, and the watch
stays as it was. Give the folder to `/hr-watch` without quotes; spaces in it are fine. For example:

```text
/hr-watch <repo>/.runs/my-run mode=auto doc=<repo>/docs/my-fleet-WORKFLOW.md
```

#### What `/clear` keeps and what it resets

| `/clear` keeps | `/clear` resets |
|---|---|
| The session's background agents. They keep their names and still answer `SendMessage`. | The plugin's own stored state: the watch's settings and the roster's counters. |
| The session's crons. | |
| The roster in the pane. | |

The plugin keeps what it needs in process memory, so a clear does not lose the hand-off: in `auto` mode
it writes the watch back right after its own clear; in `nudge` mode it notices your `/clear`, sends the
resume prompt, and arms the watch again. Either way, the new context's `hr_watch` call re-arms it with
the same arguments.

</details>

---

## Together: running a workflow across a fleet

The two halves and the watch fit together. The main session acts as the orchestrator. It starts named
role agents with Claude Code's own `Agent` tool, for example
`Agent({ name: 'planner-42', model: 'opus', subagent_type: 'general-purpose', prompt: '<path to brief>' })`.
The pane is your window onto them. The watch keeps the orchestrator going across context resets, and a
background agent can run the engine through its Skill tool.

[`examples/Native-Agent-Fleet-WORKFLOW.md`](examples/Native-Agent-Fleet-WORKFLOW.md) (for Claude Code)
and [`examples/Antigravity-Agent-Fleet-WORKFLOW.md`](examples/Antigravity-Agent-Fleet-WORKFLOW.md) (for
Google Antigravity) are complete fleet workflows that do all of this. Each part your repository
supplies, such as its methodology document, item tracker, naming, review chain and gates, is marked
with a `<slot: …>` placeholder.

### What a repo must provide

1. **A run folder for each run**, inside the repository and ignored by git, so any later session finds
   it by path:

   ```text
   <repo>/.runs/<run-name>/
     orchestrator-state.md   the run-state file: every ruling, dispatch and verification, as it happens
     briefs/                 one brief file per agent
     reports/                every report an agent writes
     handoffs/               orchestrator and agent hand-off files
   ```

2. **A hand-off shape** that ends with a section headed **Phases run so far**, then a section headed
   **Next three actions**. The new context continues from the last.
3. **A workflow document** the new context reads in full after a hand-off, passed as `workflowDoc`.
4. **Arming at kickoff.** The orchestrator calls `hr_watch` with the run folder, the mode and the
   workflow document when a run starts, and calls `hr_off` when it ends.

### Limits of named agents

These were measured, not assumed:

- Only the main session can start named agents. A named agent that tries to start another is refused, so
  the roster is flat.
- A named agent has no `ListAgents` tool and no `AskUserQuestion` tool. Questions for the person go
  through the main session.
- A named agent's own helpers are unnamed and run in the foreground. The agent waits for each one.
- The session's permission mode and plan mode apply to every agent in the tree.
- A background agent can call skills but not plugin commands. That is why the engine is the
  `workflow-orchestrator:workflow-start` skill rather than a command.

---

## Loading the plugin

- **Google Antigravity:** install globally into your profile with `agy plugin install ./workflow-orchestrator`
  (validate locally with `agy plugin validate ./workflow-orchestrator`), or load per-workspace under
  `.agents/plugins/workflow-orchestrator`.
- **Claude Code subscribers:** install from this marketplace, as in [Install](#install), and update
  through `/plugin`.
- **Claude Code developers:** working on a local clone, point the `CLAUDE_CODE_PLUGIN_DIRS` environment
  variable at the clone, which reloads the plugin as files change. While doing that, disable the
  installed copy, through `/plugin` or its entry in your settings' `enabledPlugins`.

Never load two copies in the same host at once. Both copies would register the same commands, tools and
pane, and you would see each one twice.

---

## Writing your pipeline

[`docs/authoring-workflows.md`](docs/authoring-workflows.md) covers the directive fields, gates and
routing. [`examples/README.md`](examples/README.md) explains which example to start from.

---

## Contributing

- **Version in three places.** A release bumps the version in `.antigravity-plugin/plugin.json`,
  `.claude-plugin/plugin.json`, and `.claude-plugin/marketplace.json`, and adds a `CHANGELOG.md` entry.
- **Run the tests.** Run `node --test tests/antigravity.test.mjs` for the Antigravity runtime and
  manifests, and `claude plugin validate` / `claude plugin test` / `tsc` when touching Claude Code's
  `hooks/`, `types/`, or `tests/sidebar.test.tsx`.
- **Examples stay sanitized.** The examples must never contain organization names, confidential details,
  or absolute internal paths. Private or custom skill names are marked as examples.
- **The engine is self-contained.** `skills/workflow-start/SKILL.md` must not depend on anything outside
  the target project. It reads the target project's workflow file at runtime and never hard-codes another
  project's phases.

---

## What's in the box

```text
.antigravity-plugin/  Google Antigravity plugin manifest
.claude-plugin/       Claude Code plugin and marketplace manifests
skills/               the shared workflow-start engine (/workflow-start)
antigravity/          Antigravity slash-command skills, lifecycle hooks, stdio MCP server, and MCP App UI
hooks.json            Antigravity lifecycle hooks definition
mcp_config.json       Antigravity stdio MCP server configuration
assets/               plugin icon (logo.svg)
commands/             Claude Code /workflow-capture authoring command
hooks/                Claude Code Agents pane, context gauge, context watch, and tools
types/                type definitions for the Claude Code hooks module
tests/                tests for both the Claude Code hooks module and the Antigravity runtime
docs/                 the authoring guide and the README images
examples/             minimal, sanitized real pipelines, and fleet templates for Claude Code & Antigravity
```

---

## Related

Custom agents to compose into your pipeline (the `quality-agents:*` references in the examples come from
here): **[chrisghughes-alt/ClaudeCodeAgents](https://github.com/chrisghughes-alt/ClaudeCodeAgents)**.

---

## License

[MIT](LICENSE)
