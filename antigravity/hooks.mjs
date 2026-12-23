#!/usr/bin/env node
import fs from 'node:fs';
import {
  DONE_STATUSES,
  blankAgentRow,
  defaultHrState,
  estimateContextGauge,
  isOn,
  isStaleHandoff,
  mutateWorkspace,
  nudgeText,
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

export function handleHookEvent(input, { dataDir = resolveDataDir(), now = Date.now() } = {}) {
  if (!input || typeof input !== 'object') return {};

  const eventName = input.hookEventName;
  const conversationId = input.conversationId;
  const workspaceHint = {
    workspacePaths: input.workspacePaths,
    cwd: input.cwd,
  };

  if (eventName === 'SessionStart') {
    const { result } = mutateWorkspace(dataDir, workspaceHint, (bucket) => {
      bucket.activeConversationId = conversationId ?? bucket.activeConversationId;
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
      bucket.activeConversationId = conversationId ?? bucket.activeConversationId;
      const hr = bucket.hr ?? defaultHrState();
      const gauge = estimateContextGauge({
        transcriptPath: input.transcriptPath,
        modelName: input.modelName,
        windowTokens: hr.windowTokens,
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
        const prev = map[id] ?? blankAgentRow(id, now);
        map[id] = {
          ...prev,
          status: 'running',
          activity: 'receiving message',
          endedAt: undefined,
          steps: prev.steps + 1,
          lastAt: now,
        };
      } else if (name === 'swarm' && typeof args.action === 'string') {
        if (args.action === 'add' && typeof args.name === 'string' && args.name.trim()) {
          const base = args.name.trim();
          const count = Array.isArray(args.tasks) && args.tasks.length > 0
            ? args.tasks.length
            : typeof args.n === 'number' && args.n > 1
              ? args.n
              : 1;
          const workerNames = count > 1
            ? Array.from({ length: count }, (_, i) => `${base}-${i + 1}`)
            : [base];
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
    const callId = toolCall.id ?? '';
    const hasError = Boolean(input.error);

    mutateWorkspace(dataDir, workspaceHint, (bucket) => {
      bucket.updatedAt = now;
      const map = { ...(bucket.agents ?? {}) };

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
        const prev = map[id] ?? blankAgentRow(id, now);
        map[id] = {
          ...prev,
          status: hasError ? 'failed' : 'running',
          activity: hasError ? '' : 'working',
          lastAt: now,
        };
      } else if (name === 'manage_subagents') {
        const action = args.Action;
        if (action === 'kill' && Array.isArray(args.ConversationIds)) {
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
      } else if (name === 'swarm' && !hasError) {
        if (args.action === 'kill' && typeof args.name === 'string') {
          const target = args.name.trim();
          for (const [id, row] of Object.entries(map)) {
            if (id === `swarm:${target}` || row.name === target || row.name?.startsWith(`${target}-`)) {
              map[id] = { ...row, status: 'killed', activity: '', endedAt: now, lastAt: now };
            }
          }
        } else if (args.action === 'model' && typeof args.model === 'string') {
          const target = typeof args.name === 'string' ? args.name.trim() : '';
          for (const [id, row] of Object.entries(map)) {
            if (
              target === 'all' ||
              id === `swarm:${target}` ||
              row.name === target ||
              (target && row.name?.startsWith(`${target}-`))
            ) {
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
      bucket.activeConversationId = conversationId ?? bucket.activeConversationId;
      bucket.updatedAt = now;

      // Reconcile background subagent completion when Antigravity reports fullyIdle: true.
      if (input.fullyIdle === true && bucket.agents) {
        const map = { ...bucket.agents };
        for (const [id, row] of Object.entries(map)) {
          if (row.type !== 'swarm' && (row.status === 'running' || row.status === 'pending')) {
            map[id] = {
              ...row,
              status: 'idle',
              activity: '',
              lastAt: now,
            };
          }
        }
        bucket.agents = map;
      }

      let hr = bucket.hr ?? defaultHrState();
      const gauge = estimateContextGauge({
        transcriptPath: input.transcriptPath,
        modelName: input.modelName,
        windowTokens: hr.windowTokens,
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
        const isDue = percent !== undefined && !hr.waitsForDrop && percent >= hr.threshold;
        if (isAsked || isDue) {
          bucket.hr = {
            ...hr,
            phase: 'nudged',
            nudgedAt: now,
            handsOffNow: undefined,
            handoffPath: undefined,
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
  const output = handleHookEvent(input);
  process.stdout.write(`${JSON.stringify(output ?? {})}\n`);
}

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch(() => {
    process.stdout.write('{}\n');
  });
}
