#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ACTIVE_STATUSES,
  DONE_STATUSES,
  blankAgentRow,
  defaultHrState,
  estimateContextGauge,
  isOn,
  isStaleHandoff,
  mutateWorkspace,
  nudgeText,
  parseCliDataDir,
  pruneAgents,
  resolveDataDir,
  resumeText,
  seeHandoffSync,
  windowForModel,
} from './state.mjs';

function firstLineSummary(text = '', maxLen = 96) {
  const first = String(text).trim().split(/\r?\n/)[0] ?? '';
  if (first.length <= maxLen) return first;
  return `${first.slice(0, maxLen - 1)}…`;
}

function extractConversationIds(resultPayload) {
  if (!resultPayload) return [];
  const text = typeof resultPayload === 'string' ? resultPayload : JSON.stringify(resultPayload);
  const found = [];
  const seen = new Set();
  const add = (id) => {
    const clean = String(id).trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      found.push(clean);
    }
  };

  for (const m of text.matchAll(/"conversationI[dD]"\s*:\s*"([^"]+)"/g)) add(m[1]);
  for (const m of text.matchAll(/conversation:\/\/([A-Za-z0-9/_-]+)/g)) add(m[1]);
  if (found.length === 0) {
    for (const m of text.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi)) {
      add(m[0]);
    }
  }
  return found;
}

function parseSubagentListObjects(resultPayload) {
  if (!resultPayload) return [];
  const text = typeof resultPayload === 'string' ? resultPayload : JSON.stringify(resultPayload);
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.filter((x) => x && typeof x === 'object' && x.conversationId);
    if (Array.isArray(parsed?.subagents)) {
      return parsed.subagents.filter((x) => x && typeof x === 'object' && x.conversationId);
    }
  } catch {
    // Result may wrap JSON inside prose lines; scan JSON object lines.
  }
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (Array.isArray(obj)) {
        for (const item of obj) {
          if (item && typeof item === 'object' && item.conversationId) rows.push(item);
        }
      } else if (obj && typeof obj === 'object' && obj.conversationId) {
        rows.push(obj);
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return rows;
}

function mapAntigravitySubagentState(liveState) {
  switch (liveState) {
    case 'running':
      return 'running';
    case 'idle':
    case 'waiting_for_message':
      return 'idle';
    case 'waiting_for_input':
    case 'waiting_for_dependents':
      return 'waiting';
    case 'canceling':
      return 'killed';
    case 'errored':
      return 'failed';
    default:
      return liveState || 'running';
  }
}

const SPAWN_IN_FLIGHT_MS = 2 * 60_000;

/** A conversation the roster knows as a spawned subagent: it is not the orchestrator. */
function isSubagentConversation(bucket, id) {
  const row = id ? bucket.agents?.[id] : undefined;
  return Boolean(row && row.type !== 'swarm');
}

/** A subagent's own SessionStart can arrive before the spawning call returns its id. */
function isSpawnInFlight(bucket, at) {
  return Object.values(bucket.agents ?? {}).some(
    (row) => row.status === 'pending' && at - row.startedAt < SPAWN_IN_FLIGHT_MS,
  );
}

/**
 * State is kept per workspace, and a workspace holds more than one conversation: subagents, and
 * chats the user opened for something else. The watch belongs to the conversation that armed it
 * (`sourceConversationId`); the others must not be measured, nudged or let move the gauge.
 */
function isWatchedConversation(hr, id) {
  return !id || !hr?.sourceConversationId || hr.sourceConversationId === id;
}

function swarmWorkerNames(args) {
  const base = typeof args?.name === 'string' ? args.name.trim() : '';
  if (!base) return [];
  const count = Array.isArray(args.tasks) && args.tasks.length > 0
    ? args.tasks.length
    : typeof args.n === 'number' && args.n > 1
      ? args.n
      : 1;
  return count > 1 ? Array.from({ length: count }, (_, i) => `${base}-${i + 1}`) : [base];
}

/** The rows of one swarm: its own row, or its numbered workers. Never a subagent with a like name. */
function isSwarmRowOf(id, row, target) {
  if (row.type !== 'swarm' || !target) return false;
  if (id === `swarm:${target}`) return true;
  const rest = id.startsWith(`swarm:${target}-`) ? id.slice(`swarm:${target}-`.length) : '';
  return /^\d+$/.test(rest);
}

export function handleHookEvent(input, { dataDir = resolveDataDir(), now = Date.now() } = {}) {
  if (!input || typeof input !== 'object') return {};

  const eventName = input.hookEventName;
  const conversationId = input.conversationId;
  const workspaceHint = {
    workspacePaths: input.workspacePaths,
    cwd: input.cwd,
    fromHook: true,
  };

  if (eventName === 'SessionStart') {
    const { result } = mutateWorkspace(dataDir, workspaceHint, (bucket) => {
      // A subagent's start is not a successor: it must not be handed the hand-off, nor use it up.
      if (isSubagentConversation(bucket, conversationId) || isSpawnInFlight(bucket, now)) return {};

      if (conversationId && conversationId !== bucket.activeConversationId) {
        // A new conversation: rows that finished or went idle under the last one are history.
        bucket.agents = Object.fromEntries(
          Object.entries(bucket.agents ?? {}).filter(([, row]) => ACTIVE_STATUSES.has(row.status)),
        );
        bucket.pendingSpawns = {};
      }
      bucket.activeConversationId = conversationId ?? bucket.activeConversationId;
      bucket.turnStartedAt = undefined;
      bucket.updatedAt = now;

      let hr = bucket.hr ?? defaultHrState();
      if (hr.phase === 'nudged') {
        hr = seeHandoffSync(hr);
      }

      const isDifferentSession =
        !conversationId || !hr.sourceConversationId || conversationId !== hr.sourceConversationId;

      if (hr.phase === 'ready' && hr.handoffPath && isDifferentSession && fs.existsSync(hr.handoffPath)) {
        const prompt = resumeText(hr.handoffPath, hr);
        bucket.hr = {
          ...hr,
          phase: 'armed',
          waitsForDrop: true,
          nudgeAbovePercent: undefined,
          nudgedAt: undefined,
          handoffAt: undefined,
          workedSince: undefined,
          isStale: undefined,
          handsOffNow: undefined,
          staleNotified: undefined,
          sourceConversationId: conversationId,
        };
        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: prompt,
              },
            },
          ],
        };
      }

      bucket.hr = hr;
      return {};
    });
    return result;
  }

  if (eventName === 'PreInvocation') {
    const { result } = mutateWorkspace(dataDir, workspaceHint, (bucket) => {
      const hr = bucket.hr ?? defaultHrState();
      if (isSubagentConversation(bucket, conversationId)) return {};
      if (isOn(hr) && !isWatchedConversation(hr, conversationId)) return {};
      bucket.activeConversationId = conversationId ?? bucket.activeConversationId;
      // When this turn began, so Stop can tell the turn that wrote a hand-off from a later one.
      if (input.invocationNum === 0 || bucket.turnStartedAt === undefined) bucket.turnStartedAt = now;
      const gauge = estimateContextGauge({
        transcriptPath: input.transcriptPath,
        modelName: input.modelName,
        windowTokens: hr.windowTokens,
        previous: bucket.gauge,
      });
      bucket.gauge = gauge;
      bucket.updatedAt = now;

      if (hr.phase === 'armed' && hr.waitsForDrop && gauge.percent !== undefined && gauge.percent < hr.threshold) {
        bucket.hr = { ...hr, waitsForDrop: undefined };
      }

      if (bucket.hr?.phase === 'nudged') {
        bucket.hr = seeHandoffSync(bucket.hr);
      }

      if (bucket.hr?.phase === 'ready' && isStaleHandoff(bucket.hr, now) && !bucket.hr.isStale) {
        bucket.hr = { ...bucket.hr, isStale: true };
      }

      // On the first model call of a turn, emit a one-time notice if a ready handoff went stale.
      if (
        (input.invocationNum ?? 0) === 0 &&
        bucket.hr?.phase === 'ready' &&
        bucket.hr.isStale &&
        !bucket.hr.staleNotified
      ) {
        bucket.hr = { ...bucket.hr, staleNotified: true };
        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage:
                  '[HR] Note: the existing hand-off file is over 5 minutes old and work has continued since. Run /hr-handoff (or call hr_handoff) before starting a successor session if you want a fresh hand-off.',
              },
            },
          ],
        };
      }

      return {};
    });
    return result;
  }

  if (eventName === 'PreToolUse') {
    const toolCall = input.toolCall;
    if (!toolCall || typeof toolCall !== 'object') return {};
    const name = toolCall.name;
    const args = toolCall.args ?? {};
    const callId = toolCall.id ?? `call-${now}`;

    mutateWorkspace(dataDir, workspaceHint, (bucket) => {
      bucket.updatedAt = now;
      const map = { ...(bucket.agents ?? {}) };

      if (name === 'invoke_subagent' && Array.isArray(args.Subagents)) {
        const pendingIds = [];
        args.Subagents.forEach((entry, idx) => {
          const tempId = `pending:${callId}:${idx}`;
          pendingIds.push(tempId);
          map[tempId] = {
            ...blankAgentRow(tempId, now),
            name: entry?.Role || entry?.TypeName || `subagent-${idx + 1}`,
            type: entry?.TypeName || 'self',
            model: entry?.Model || input.modelName || 'inherit',
            description: firstLineSummary(entry?.Prompt || entry?.Role || ''),
            status: 'pending',
            activity: 'spawning',
            window: windowForModel(entry?.Model || input.modelName),
          };
        });
        bucket.pendingSpawns = { ...(bucket.pendingSpawns ?? {}), [callId]: pendingIds };
      } else if (name === 'send_message' && typeof args.Recipient === 'string' && args.Recipient.trim()) {
        const id = args.Recipient.trim();
        const known = map[id];
        const prev = known ?? blankAgentRow(id, now);
        map[id] = {
          ...prev,
          status: 'running',
          activity: 'receiving message',
          endedAt: undefined,
          steps: prev.steps + 1,
          lastAt: now,
          // What to put back if the send fails; `null` means this send made the row.
          beforeMessage: known
            ? { status: known.status, activity: known.activity, endedAt: known.endedAt ?? null }
            : null,
        };
      } else if (name === 'swarm' && typeof args.action === 'string') {
        if (args.action === 'add' && typeof args.name === 'string' && args.name.trim()) {
          const workerNames = swarmWorkerNames(args);
          workerNames.forEach((workerName, idx) => {
            const id = `swarm:${workerName}`;
            const sliceDesc = Array.isArray(args.tasks) && args.tasks[idx] ? args.tasks[idx] : args.brief;
            map[id] = {
              ...(map[id] ?? blankAgentRow(id, now)),
              name: workerName,
              type: 'swarm',
              model: args.model || input.modelName || 'inherit',
              description: firstLineSummary(sliceDesc || workerName),
              status: 'running',
              activity: 'working',
              endedAt: undefined,
              lastAt: now,
            };
          });
        }
      }

      bucket.agents = pruneAgents(map);
    });
    return {};
  }

  if (eventName === 'PostToolUse') {
    const toolCall = input.toolCall;
    if (!toolCall || typeof toolCall !== 'object') return {};
    const name = toolCall.name;
    const args = toolCall.args ?? {};
    const hasError = Boolean(input.error);

    mutateWorkspace(dataDir, workspaceHint, (bucket) => {
      bucket.updatedAt = now;
      const map = { ...(bucket.agents ?? {}) };
      // PreToolUse keyed a call with no id by the clock, which this hook cannot recompute; such a
      // call is matched to the oldest spawn still waiting.
      const callId = toolCall.id ?? Object.keys(bucket.pendingSpawns ?? {})[0] ?? '';

      if (name === 'invoke_subagent') {
        const pendingIds = bucket.pendingSpawns?.[callId] ?? [];
        const realIds = extractConversationIds(input.result);
        pendingIds.forEach((tempId, idx) => {
          const row = map[tempId];
          if (!row) return;
          delete map[tempId];
          const finalId = realIds[idx] ?? `subagent:${callId}:${idx + 1}`;
          map[finalId] = {
            ...row,
            id: finalId,
            status: hasError ? 'failed' : 'running',
            activity: hasError ? '' : 'working',
            endedAt: hasError ? now : undefined,
            steps: row.steps + 1,
            lastAt: now,
          };
        });
        if (bucket.pendingSpawns) delete bucket.pendingSpawns[callId];
      } else if (name === 'send_message' && typeof args.Recipient === 'string' && args.Recipient.trim()) {
        const id = args.Recipient.trim();
        const { beforeMessage, ...prev } = map[id] ?? blankAgentRow(id, now);
        if (!hasError) {
          map[id] = { ...prev, status: 'running', activity: 'working', lastAt: now };
        } else if (beforeMessage) {
          // The send failed, not the agent: it is as it was before the send.
          map[id] = {
            ...prev,
            status: beforeMessage.status,
            activity: beforeMessage.activity,
            endedAt: beforeMessage.endedAt ?? undefined,
            lastAt: now,
          };
        } else {
          delete map[id];
        }
      } else if (name === 'manage_subagents') {
        const action = args.Action;
        if (hasError && action !== 'list') {
          // A refused kill stopped nothing.
        } else if (action === 'kill' && Array.isArray(args.ConversationIds)) {
          for (const id of args.ConversationIds) {
            if (typeof id === 'string' && map[id]) {
              map[id] = { ...map[id], status: 'killed', activity: '', endedAt: now, lastAt: now };
            }
          }
        } else if (action === 'kill_all') {
          for (const [id, row] of Object.entries(map)) {
            if (row.type !== 'swarm' && !DONE_STATUSES.has(row.status)) {
              map[id] = { ...row, status: 'killed', activity: '', endedAt: now, lastAt: now };
            }
          }
        } else if (action === 'list') {
          const liveRows = parseSubagentListObjects(input.result);
          for (const live of liveRows) {
            const id = live.conversationId;
            const prev = map[id] ?? blankAgentRow(id, now);
            const mappedStatus = mapAntigravitySubagentState(live.state);
            const isDone = DONE_STATUSES.has(mappedStatus);
            const subGauge = live.transcript
              ? estimateContextGauge({ transcriptPath: live.transcript, modelName: prev.model })
              : undefined;
            map[id] = {
              ...prev,
              id,
              name: live.role || prev.name,
              type: live.type || prev.type,
              status: mappedStatus,
              activity: isDone ? '' : live.stateDetail || (mappedStatus === 'idle' ? '' : prev.activity),
              context: subGauge?.tokens ?? prev.context,
              tokensIn: Math.max(prev.tokensIn, subGauge?.tokens ?? 0),
              window: subGauge?.window ?? prev.window,
              endedAt: isDone ? prev.endedAt ?? now : undefined,
              lastAt: now,
            };
          }
        }
      } else if (name === 'swarm' && hasError) {
        if (args.action === 'add') {
          // PreToolUse drew these rows as running; the add failed, so they never ran.
          for (const workerName of swarmWorkerNames(args)) {
            const id = `swarm:${workerName}`;
            if (map[id]) map[id] = { ...map[id], status: 'failed', activity: '', endedAt: now, lastAt: now };
          }
        }
      } else if (name === 'swarm') {
        if (args.action === 'kill' && typeof args.name === 'string') {
          const target = args.name.trim();
          for (const [id, row] of Object.entries(map)) {
            if (isSwarmRowOf(id, row, target)) {
              map[id] = { ...row, status: 'killed', activity: '', endedAt: now, lastAt: now };
            }
          }
        } else if (args.action === 'model' && typeof args.model === 'string') {
          const target = typeof args.name === 'string' ? args.name.trim() : '';
          for (const [id, row] of Object.entries(map)) {
            if ((target === 'all' && row.type === 'swarm') || isSwarmRowOf(id, row, target)) {
              map[id] = { ...row, model: args.model, lastAt: now };
            }
          }
        }
      }

      bucket.agents = pruneAgents(map);

      // Check immediately if a file-writing tool just produced the requested HR handoff.
      if (bucket.hr?.phase === 'nudged') {
        bucket.hr = seeHandoffSync(bucket.hr);
      }
    });
    return {};
  }

  if (eventName === 'Stop') {
    const { result } = mutateWorkspace(dataDir, workspaceHint, (bucket) => {
      let hr = bucket.hr ?? defaultHrState();
      // A subagent's turn end, or another chat's, says nothing about the watched conversation.
      if (isSubagentConversation(bucket, conversationId)) return {};
      if (isOn(hr) && !isWatchedConversation(hr, conversationId)) return {};
      bucket.activeConversationId = conversationId ?? bucket.activeConversationId;
      bucket.updatedAt = now;
      const turnStartedAt = bucket.turnStartedAt;
      bucket.turnStartedAt = undefined;

      // Antigravity reports fullyIdle when nothing is left running in the background: a subagent
      // still drawn as working has finished, and a swarm worker is no longer working.
      if (input.fullyIdle === true && bucket.agents) {
        const map = { ...bucket.agents };
        for (const [id, row] of Object.entries(map)) {
          if (row.status !== 'running' && row.status !== 'pending') continue;
          map[id] =
            row.type === 'swarm'
              ? { ...row, status: 'idle', activity: '', lastAt: now }
              : { ...row, status: 'completed', activity: '', endedAt: now, lastAt: now };
        }
        bucket.agents = map;
      }

      const gauge = estimateContextGauge({
        transcriptPath: input.transcriptPath,
        modelName: input.modelName,
        windowTokens: hr.windowTokens,
        previous: bucket.gauge,
      });
      bucket.gauge = gauge;

      if (!isOn(hr)) return {};

      if (hr.phase === 'armed' && hr.waitsForDrop && gauge.percent !== undefined && gauge.percent < hr.threshold) {
        hr = { ...hr, waitsForDrop: undefined };
        bucket.hr = hr;
      }

      // 1. If nudged, check whether this turn wrote the handoff file.
      if (hr.phase === 'nudged') {
        const seen = seeHandoffSync(hr);
        bucket.hr = {
          ...seen,
          ...(conversationId ? { sourceConversationId: conversationId } : {}),
        };
        return {};
      }

      // 2. If already ready and a subsequent normal turn ended, mark workedSince for staleness tracking.
      if (hr.phase === 'ready' && input.terminationReason === 'NO_TOOL_CALL') {
        // PostToolUse already moved the watch to `ready` inside the turn that wrote the file. That
        // turn ending is not work done since the hand-off; only a turn begun after it is.
        const isWritingTurn =
          typeof turnStartedAt === 'number' && typeof hr.handoffAt === 'number' && turnStartedAt <= hr.handoffAt;
        if (isWritingTurn) return {};
        const updated = {
          ...hr,
          workedSince: true,
        };
        updated.isStale = isStaleHandoff(updated, now) ? true : updated.isStale;
        bucket.hr = updated;
        return {};
      }

      // 3. If armed, check whether threshold (or handsOffNow) was reached on a normal turn end.
      if (
        hr.phase === 'armed' &&
        input.terminationReason === 'NO_TOOL_CALL' &&
        !input.continuationActive
      ) {
        const isAsked = hr.handsOffNow === true;
        const percent = gauge.percent;
        const isDue =
          percent !== undefined &&
          !hr.waitsForDrop &&
          percent >= Math.max(hr.threshold, hr.nudgeAbovePercent ?? 0);
        if (isAsked || isDue) {
          bucket.hr = {
            ...hr,
            phase: 'nudged',
            nudgedAt: now,
            handsOffNow: undefined,
            handoffPath: undefined,
            nudgeAbovePercent: undefined,
            ...(conversationId ? { sourceConversationId: conversationId } : {}),
          };
          return {
            decision: 'continue',
            reason: nudgeText(percent, hr.runFolder, hr.workflowDoc),
          };
        }
      }

      return {};
    });
    return result;
  }

  return {};
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) {
    raw += chunk;
  }
  if (!raw.trim()) {
    process.stdout.write('{}\n');
    return;
  }
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.stdout.write('{}\n');
    return;
  }
  const output = handleHookEvent(input, { dataDir: resolveDataDir(parseCliDataDir()) });
  process.stdout.write(`${JSON.stringify(output ?? {})}\n`);
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch(() => {
    process.stdout.write('{}\n');
  });
}
