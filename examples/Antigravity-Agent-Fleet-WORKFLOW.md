# <Project> Fleet Workflow — Google Antigravity (background subagents)

This document is the executable pipeline for running one or more work items across **background
subagents** in Google Antigravity, started with `invoke_subagent` (or `/swarm`). The main conversation
is the **orchestrator**: it dispatches, verifies and rules, and does no heavy work itself. The
`workflow-orchestrator` plugin supplies the window onto the fleet (the **Agents & HR** side panel and
the `agents` MCP tool) and the HR context watch that hands the orchestrator over to a fresh
conversation when its context fills up.

`/workflow-start --file docs/<this file> <work items>` drives this file phase by phase. Each phase's
prose is the human and agent reference; its **Orchestrator directives** subsection is authoritative for
control flow.

**Slots.** Everything marked `<slot: …>` is something your repository supplies. Fill each one before
the first run, or delete the sentence that holds it if it does not apply. The slots are:

- `<slot: methodology document>`: the workflow that says what happens *inside* one work item (spec
  shape, review protocol, test rules, gate wording), for example your `docs/WORKFLOW.md`. This file
  says who runs which part, how items are coordinated, and where the orchestrator sits. Where the two
  conflict on fleet mechanics, this file wins; on methodology, the methodology document wins.
- `<slot: item tracker and id format>`: where work items live and how they are named.
- `<slot: branch, worktree and environment naming>`: how one item's branch, worktree, and any
  container, port or database are named.
- `<slot: review chain>`: who reviews an item's work, and in what order.
- `<slot: verification gates>`: the build, test and lint commands an item must pass.
- `<slot: merge and push gates>`: how work reaches your default branch and your remote.
- `<slot: model tiers>`: which model tier (`inherit`, `pro`, `flash`, `flash_lite`) runs the
  orchestrator, each role subagent, and their helpers.

---

## Division of authority

The person keeps: the run plan (which items, what order), product rulings, merge consent, and push
consent. `<slot: anything else your team keeps with the person>`. Everything else is delegated to the
orchestrator, including spec and plan approval on the person's behalf, review dispositions that do not
change product behaviour, and answering subagents' questions that the code or the documents already
settle.

One more party exists: the plugin's **HR context watch** (shown in the Agents & HR side panel). It is
not an agent. Its only authority is the orchestrator's own context budget: at the threshold a lifecycle
hook asks the orchestrator for a hand-off file, and starting a new conversation in the workspace (or
clicking **Resume in New Chat** in the side panel) automatically injects the successor resume prompt via
`SessionStart`.

## What Antigravity and the plugin give the orchestrator

| Need | Mechanism |
|---|---|
| Start a role subagent | `invoke_subagent({ Subagents: [{ TypeName: 'self', Role: 'planner-<item id>', Model: '<slot: role model>', Prompt: 'Read <absolute path to brief file> and execute your assignment.' }] })`. Returns each subagent's `conversationId`; record it in `orchestrator-state.md`. |
| Message a subagent | `send_message({ Recipient: '<conversationId>', Message: '...' })`. Resumes an idle subagent in its existing context. |
| See the roster | `manage_subagents({ Action: 'list' })`, the **Agents & HR** side panel (`/agent-sidebar`), Antigravity's built-in Subagents pane (`/agents` in CLI), and the `agents` MCP tool. |
| Stop a subagent | `manage_subagents({ Action: 'kill', ConversationIds: ['<conversationId>'] })` after confirming live state with `manage_subagents({ Action: 'list' })`. |
| Arm the context watch | `hr_watch({ runFolder, mode, threshold, workflowDoc })` from `workflow-orchestrator`; `hr_off()` turns it off. The person can also run `/hr-watch`, `/hr-handoff`, `/hr-resume`, and `/hr-off`. |
| Recurring heartbeat | `create_trigger({ schedule_type: 'cron', cron_expression: '*/30 * * * *', resume_current_conversation: true, skip_if_still_running: true, prompt: '...' })`; remove at run end with `delete_trigger`. |
| Hand over to a fresh context | At threshold, the `Stop` hook prompts for `<runFolder>/handoffs/orchestrator-handoff-YYYYMMDD-HHMM.md`. Opening a new conversation in the workspace (or clicking **Resume in New Chat** in the Agents & HR panel) automatically injects the `[HR] Successor start…` prompt via `SessionStart`. |

## Run folder

Every run has a folder inside the repository, ignored by git, so it survives across conversations and
any successor finds it by path: `<repo>/.runs/<run-name>/`. It holds:

- `orchestrator-state.md`: the run-state file (see Fleet conventions).
- `briefs/`: every subagent brief and task note.
- `reports/`: every report a subagent writes.
- `handoffs/`: orchestrator and subagent hand-off documents.
- `<slot: anything else your runs keep, such as test credentials that must never be committed>`.

---

## Fleet conventions (binding)

- **Role subagents are tracked by role title and `conversationId`.** Record every spawned subagent's
  `Role` (`planner-<id>`, `implementer-<id>`, `review-<id>`, `verify-<id>`) and returned
  `conversationId` in `orchestrator-state.md` immediately on spawn.
- **Every subagent gets its brief as a file** in the run folder's `briefs/`, and the `invoke_subagent`
  prompt points at that absolute file path. A brief carries: the role and where its assignment ends
  ("your assignment ENDS at …"), rulings already made, the naming block from `<slot: branch, worktree
  and environment naming>`, required reading, helper model rules from `<slot: model tiers>`,
  verification duties, the comms protocol below, and a fixed final-report format.
- **Comms protocol.** When a subagent needs a product ruling, it reports the question clearly and pauses
  rather than guessing; the orchestrator answers from code/docs or asks the person via `ask_question`,
  then resumes the subagent with `send_message`. No polling loops: Antigravity wakes the orchestrator
  reactively when a subagent reports back.
- **Disk over notice.** Subagents write reports and deliverables to files under `reports/` and reply
  with the path. The orchestrator reads the file and checks it against `git log`, `git status`,
  `git show --stat` and test output before acting.
- **The orchestrator does no heavy work itself.** Reading artifacts in full at approval points, quick
  verification greps and short git checks are its job. Authoring, coding and long test runs are
  dispatched to role subagents.
- **Workspace isolation.** On local surfaces that support `Workspace: 'share'` or `'branch'`, review
  whether edits need a dedicated git worktree inside the repository so commits survive subagent
  termination; in remote sandboxes where subagent workspace mode is `'inherit'`, create and manage
  explicit git worktrees on disk and pass their absolute paths in each brief.
- **Heartbeat (every 30 minutes).** At Startup the orchestrator schedules a cron trigger via
  `create_trigger` (`cron_expression: '*/30 * * * *'`, `resume_current_conversation: true`,
  `skip_if_still_running: true`) and records its `trigger_id` in `orchestrator-state.md`. On each tick,
  call `manage_subagents({ Action: 'list' })` and `agents`, compare against `orchestrator-state.md`,
  nudge any silent or blocked subagent with `send_message`, and recycle any subagent whose context has
  grown past its token threshold.
- **Orchestrator succession.** Because subagents belong to the conversation that spawned them, aim to
  hand off cleanly at unit/phase boundaries or ensure active subagents persist their state to
  `reports/` and `handoffs/` on disk. When the HR watch triggers a hand-off, write
  `<run folder>/handoffs/orchestrator-handoff-YYYYMMDD-HHMM.md` ending with **Phases run so far** and
  **Next three actions**, update `orchestrator-state.md`, and end the turn. Starting a new conversation
  in the workspace automatically injects `[HR] Successor start…`, re-arms `hr_watch`, verifies
  `list_triggers`, and resumes from disk state.

---

## Startup

Before any item work, the orchestrator:

1. creates `<repo>/.runs/<run-name>/` with `orchestrator-state.md`, `briefs/`, `reports/` and
   `handoffs/` if absent, and records that this file was chosen for the run;
2. arms the HR context watch via `hr_watch({ runFolder: '<absolute run folder>', mode: '<nudge|auto>', workflowDoc: '<absolute path to this file>', workspaceRoot: '<absolute repo root>' })`;
3. calls `agents({ workspaceRoot: '<absolute repo root>' })` once so the **Agents & HR** side panel opens in the Antigravity App;
4. creates the 30-minute heartbeat cron with `create_trigger` and records its `trigger_id` in `orchestrator-state.md`;
5. records the recycle token threshold per role model tier in `orchestrator-state.md`.

Startup is performed by Phase 1's `Pre` step.

---

## Phase 1 — Assignment and run plan

The person names the work items from `<slot: item tracker and id format>`. The orchestrator checks each
item for readiness (open product decisions, overlap in files with other items, ordering constraints)
and proposes a **run plan**: item order, concurrency, naming block per item, and HR watch threshold.

**Orchestrator directives**
- Pre: perform Startup (run folder, `orchestrator-state.md`, `hr_watch`, `agents` side panel, heartbeat trigger, recycle thresholds); record all in `orchestrator-state.md`
- Invoke: none (the orchestrator reads the items, checks overlap, and drafts the run plan)
- Output: none (presented inline and recorded in `orchestrator-state.md`)
- Gate: USER CONSENT REQUIRED — the person approves the run plan (items, order, concurrency, watch settings) before any item starts. Naming items is not yet consent to the plan.
- Route: Phase 2

## Phase 2 — Item setup (per item)

The orchestrator appends the item to `orchestrator-state.md`, writes the planner brief in `briefs/`,
and spawns `planner-<id>` via `invoke_subagent`, recording its `conversationId`.

**Orchestrator directives**
- Condition: no other item's planner is committing to the same shared branch
- Invoke: none (`invoke_subagent` with `Role: 'planner-<id>'` pointing at the brief file)
- Output: the brief file in `<run folder>/briefs/` (ignored by git, not committed)
- Gate: none
- Route: Phase 3

## Phase 3 — Planning chunk

The planner loads `workflow-start` (`lookup_skill` for `workflow-start`) with `--file <slot: methodology document>`,
stopping where its brief says its assignment ends. Questions route to the orchestrator. The orchestrator
approves the spec and plan on the person's behalf only after reading each **in full** and checking their
claims against the codebase.

**Orchestrator directives**
- Invoke: none (the planner subagent runs the planning phases; the orchestrator supervises)
- Suppress: the planner's run is bounded; it must not enter implementation. Control returns to this pipeline when the plan commit is verified
- Output: spec and plan commits (verify hashes, clean tree, and file contents from git)
- Gate: orchestrator approval of spec and plan (delegated; not a gate for the person)
- Post: terminate the planner with `manage_subagents({ Action: 'kill' })` once closed out, after confirming with `manage_subagents({ Action: 'list' })`
- Route: Phase 4

## Phase 4 — Implementation chunk

An implementer subagent (`implementer-<id>`) works through the plan task by task, **strictly in order**,
verifying each commit and test run before moving to the next task. It pauses and asks rather than
improvising when the plan cannot be carried out as written. The orchestrator independently verifies the
branch against `<slot: verification gates>`.

**Orchestrator directives**
- Invoke: none (the orchestrator briefs and spawns `implementer-<id>`, then verifies)
- Output: the implemented branch, one commit per task, named per `<slot: branch, worktree and environment naming>`
- Gate: none (plan deviations are ruled by the orchestrator; scope growth goes to the person)
- Post: terminate the implementer via `manage_subagents({ Action: 'kill' })` if no longer needed
- Route: Phase 5

## Phase 5 — Review chunk

A review subagent (`review-<id>`) runs `<slot: review chain>` on the branch, applies or verifies fixes,
and re-runs `<slot: verification gates>`. Findings that change product behaviour go to the person.

**Orchestrator directives**
- Invoke: none (the orchestrator briefs and spawns `review-<id>`, rules on findings, verifies from disk)
- Output: none required (fix commits on the branch when findings were resolved that way)
- Gate: USER CONSENT REQUIRED when a critical finding remains after its fix, or when a proposed fix would change product behaviour the person ruled
- Post: terminate the review subagent via `manage_subagents({ Action: 'kill' })` if no longer needed
- Route: Phase 6

## Phase 6 — Verification chunk

`<slot: how your project verifies a change end to end, for example running the test suite and browser subagent checks against a local server, plus a short brief for manual verification>`.

**Orchestrator directives**
- Condition: `<slot: when end-to-end verification runs>`
- Invoke: none (the orchestrator briefs and spawns `verify-<id>`)
- Output: the verification report in `<run folder>/reports/`
- Gate: none here (verified problems are routed to a fix round or triaged with the person)
- Post: terminate the verification subagent via `manage_subagents({ Action: 'kill' })`
- Route: Phase 7

## Phase 7 — Merge

The orchestrator relays any manual check to the person, who may waive it explicitly. The merge follows
`<slot: merge and push gates>`. If the default branch moved since the item's branch was cut, rebase or
merge it in first and re-run the gates.

**Orchestrator directives**
- Invoke: none
- Output: the merge commit (verify from git: merge base, clean tree, commit count)
- Gate: USER CONSENT REQUIRED — explicit merge consent for each item; positive tone is not consent
- Route: Phase 8

## Phase 8 — Close-out

The orchestrator updates `<slot: item tracker and id format>`, closes the item out in
`orchestrator-state.md`, and terminates any remaining subagents for the item via `manage_subagents`. A
push is a separate step across items, with fresh explicit consent and no subagents running.

**Orchestrator directives**
- Invoke: none
- Output: `orchestrator-state.md` closed out for the item; `<slot: any close-out artifact your methodology requires>`
- Gate: USER CONSENT REQUIRED (separate and fresh, with no subagents running) for any push
- Route: more items pending → Phase 2; all items done → terminate any remaining subagents of the run, call `hr_off`, delete the heartbeat trigger with `delete_trigger`, then the pipeline is complete
