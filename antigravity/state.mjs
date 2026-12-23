import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HR_THRESHOLD = 50;
export const HR_STALE_MS = 5 * 60_000;
export const SILENT_MS = 10 * 60_000;
export const MAX_ROWS = 40;
export const MAX_PATH_CHARS = 1024;
export const DONE_STATUSES = new Set(['completed', 'failed', 'killed', 'errored', 'canceled', 'cancelled']);

export const HANDOFF_SECTIONS =
  'The handoff ends with two sections: "Phases run so far" (one line per distinct phase: what was done, ' +
  "what it produced, what approval it waited on; carry the previous handoff's lines forward) and, last, " +
  '"Next three actions".';

export function within(folder, name) {
  const sep = folder.includes('\\') ? '\\' : '/';
  return folder.endsWith(sep) ? `${folder}${name}` : `${folder}${sep}${name}`;
}

export function isSafePath(candidate) {
  return (
    typeof candidate === 'string' &&
    candidate.length > 0 &&
    candidate.length <= MAX_PATH_CHARS &&
    /^([A-Za-z]:|[\\/])/.test(candidate) &&
    !/[\u0000-\u001f\u007f]/.test(candidate)
  );
}

export function unsafePathText(field) {
  return `HR: ${field} must be an absolute path without control characters`;
}

export function isThreshold(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100;
}

export function thresholdOf(word) {
  return /^[+-]?\d+$/.test(word) ? Number(word) : Number.NaN;
}

export function modeOf(state) {
  return state?.mode === 'auto' ? 'auto' : 'nudge';
}

export function isOn(state) {
  return Boolean(state && state.phase !== 'off' && state.runFolder);
}

export function isStaleHandoff(state, at) {
  return (
    state?.phase === 'ready' &&
    state?.workedSince === true &&
    typeof state?.handoffAt === 'number' &&
    at - state.handoffAt > HR_STALE_MS
  );
}

export function armedText(folderPath, state) {
  const parts = [modeOf(state), `${state.threshold}%`];
  if (state.workflowDoc !== undefined) parts.push(`doc ${state.workflowDoc}`);
  return `HR armed on ${folderPath} (${parts.join(', ')})`;
}

/**
 * Parses `/hr-watch` arguments from the right, matching `hooks/register.tsx` (`watchArgs`).
 */
export function watchArgs(args = '') {
  const text = String(args).trim();
  const words = [...text.matchAll(/\S+/g)].map((m) => ({ word: m[0], at: m.index }));
  const out = { runFolder: '' };
  const isModeWord = (word) => /^(nudge|auto)$/i.test(word);
  const isOption = (word) => /^[^=]+=/.test(word);
  const first = words.length > 0 && (isModeWord(words[0].word) || isOption(words[0].word)) ? 0 : 1;
  const lastWord = words[words.length - 1]?.word ?? '';
  if (!isOption(lastWord)) {
    const at = words.findLastIndex((w, i) => i >= first && /^doc=/i.test(w.word));
    if (at >= first) {
      out.workflowDoc = text.slice(words[at].at + 'doc='.length);
      words.splice(at);
    }
  }
  while (words.length > first) {
    const word = words[words.length - 1].word;
    const option = /^([^=]+)=(.*)$/.exec(word);
    if (option) {
      const key = option[1].toLowerCase();
      const value = option[2];
      if (key === 'mode') out.mode ??= value.toLowerCase();
      else if (key === 'threshold') out.threshold ??= thresholdOf(value);
      else if (key === 'doc') out.workflowDoc ??= value;
      else if (key === 'window') out.windowTokens ??= thresholdOf(value);
      else return { runFolder: '', unknown: option[1] };
    } else if (isModeWord(word)) {
      out.mode ??= word.toLowerCase();
    } else if (words.length > first + 1 && isModeWord(words[words.length - 2].word) && out.threshold === undefined) {
      out.threshold = thresholdOf(word);
    } else {
      break;
    }
    words.pop();
  }
  const last = words[words.length - 1];
  out.runFolder = last === undefined ? '' : text.slice(0, last.at + last.word.length);
  return out;
}

export function nudgeText(percent, runFolder, workflowDoc) {
  const handoff = within(within(runFolder, 'handoffs'), 'orchestrator-handoff-YYYYMMDD-HHMM.md');
  const used = percent === undefined ? 'Handoff requested.' : `Context used ${Math.round(percent)}%.`;
  const head = `[HR] ${used} Write the orchestrator handoff to ${handoff} `;
  const middle =
    workflowDoc === undefined
      ? '(use the clock for the stamp), then end your turn. '
      : `(use the clock for the stamp), update ${within(runFolder, 'orchestrator-state.md')}, do whatever your workflow document ` +
        'requires at a handoff, then end your turn. ';
  const tail =
    ' Once written, tell the user that HR is ready and they can open a new conversation in this workspace ' +
    '(which will automatically resume from the handoff) or run /hr-resume.';
  return head + middle + HANDOFF_SECTIONS + tail;
}

export function resumeText(handoffPath, state) {
  const { runFolder, workflowDoc } = state;
  const mode = modeOf(state);
  if (workflowDoc === undefined) {
    return (
      `[HR] Successor start. Read ${handoffPath} in full, call the hr_watch tool ` +
      `(from workflow-orchestrator) with runFolder "${runFolder}", mode "${mode}", threshold ${state.threshold}, ` +
      "then continue from the handoff's next three actions."
    );
  }
  return (
    `[HR] Successor start. Read ${handoffPath}, ${within(runFolder, 'orchestrator-state.md')} and ${workflowDoc} in full, ` +
    'check scheduled triggers (list_triggers) and re-create the heartbeat schedule (create_trigger) only if it is gone, ' +
    `call the hr_watch tool (from workflow-orchestrator) with runFolder "${runFolder}", mode "${mode}", ` +
    `threshold ${state.threshold} and workflowDoc "${workflowDoc}", then continue from the handoff's next three actions.`
  );
}

export function resolveDataDir(explicitDir) {
  const candidates = [
    explicitDir,
    process.env.WORKFLOW_ORCHESTRATOR_DATA_DIR,
    process.env.PLUGIN_DATA,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed && !trimmed.includes('${')) {
        return path.resolve(trimmed);
      }
    }
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin-data', 'workflow-orchestrator');
}

export function normalizeWorkspaceKey(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return 'default';
  const trimmed = dirPath.trim();
  if (!trimmed) return 'default';
  // Preserve Windows drive style if testing Windows paths on Unix; otherwise path.resolve.
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    const normalized = trimmed.replace(/[\\/]+$/, '');
    return normalized[0].toLowerCase() + normalized.slice(1).replace(/\//g, '\\');
  }
  return path.resolve(trimmed).replace(/\/+$/, '') || '/';
}

function findGitRoot(startDir) {
  if (!startDir || typeof startDir !== 'string' || /^[A-Za-z]:\\/.test(startDir) && process.platform !== 'win32') {
    return null;
  }
  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 25; depth += 1) {
    try {
      if (fs.existsSync(path.join(cur, '.git')) || fs.existsSync(path.join(cur, '.jj'))) {
        return cur;
      }
    } catch {
      return null;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

export function inferWorkspaceFromRunFolder(runFolder) {
  if (!runFolder || typeof runFolder !== 'string') return null;
  const runsMatch = /^(.*?)[\\/]\.runs(?:[\\/]|$)/.exec(runFolder.trim());
  if (runsMatch && runsMatch[1]) {
    return runsMatch[1];
  }
  const gitRoot = findGitRoot(runFolder);
  if (gitRoot) return gitRoot;
  return null;
}

export function resolveWorkspaceRoot({ workspaceRoot, workspacePaths, cwd, runFolder, store } = {}) {
  if (typeof workspaceRoot === 'string' && workspaceRoot.trim()) {
    return workspaceRoot.trim();
  }
  if (Array.isArray(workspacePaths) && workspacePaths.length > 0 && typeof workspacePaths[0] === 'string' && workspacePaths[0].trim()) {
    return workspacePaths[0].trim();
  }
  const fromRun = inferWorkspaceFromRunFolder(runFolder);
  if (fromRun) return fromRun;
  if (typeof cwd === 'string' && cwd.trim()) {
    return findGitRoot(cwd.trim()) || cwd.trim();
  }
  if (store?.lastWorkspaceRoot) {
    return store.lastWorkspaceRoot;
  }
  return findGitRoot(process.cwd()) || process.cwd();
}

export function defaultHrState() {
  return {
    runFolder: '',
    phase: 'off',
    mode: 'nudge',
    threshold: HR_THRESHOLD,
  };
}

export function defaultWorkspaceBucket(workspaceRoot = '') {
  return {
    workspaceRoot,
    hr: defaultHrState(),
    gauge: { window: 200_000 },
    agents: {},
    pendingSpawns: {},
    activeConversationId: undefined,
    updatedAt: 0,
  };
}

function emptyStore() {
  return {
    version: 1,
    lastWorkspaceRoot: '',
    workspaces: {},
  };
}

function stateFilePath(dataDir) {
  return path.join(resolveDataDir(dataDir), 'state.json');
}

export function readStore(dataDir) {
  const file = stateFilePath(dataDir);
  try {
    if (!fs.existsSync(file)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || typeof parsed.workspaces !== 'object') {
      return emptyStore();
    }
    return parsed;
  } catch {
    return emptyStore();
  }
}

export function writeStore(dataDir, store) {
  const dir = resolveDataDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'state.json');
  const tmp = path.join(dir, `state.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function mutateWorkspace(dataDir, workspaceHint, mutator) {
  const store = readStore(dataDir);
  const wsRoot = resolveWorkspaceRoot({ ...workspaceHint, store });
  const key = normalizeWorkspaceKey(wsRoot);
  const bucket = store.workspaces[key] ?? defaultWorkspaceBucket(wsRoot);
  if (!bucket.workspaceRoot) bucket.workspaceRoot = wsRoot;
  if (!bucket.hr) bucket.hr = defaultHrState();
  if (!bucket.gauge) bucket.gauge = { window: 200_000 };
  if (!bucket.agents) bucket.agents = {};
  if (!bucket.pendingSpawns) bucket.pendingSpawns = {};
  store.lastWorkspaceRoot = wsRoot;
  const result = mutator(bucket, wsRoot, store);
  store.workspaces[key] = bucket;
  writeStore(dataDir, store);
  return { result, bucket, workspaceRoot: wsRoot, store };
}

export function getWorkspaceSnapshot(dataDir, workspaceHint = {}) {
  const store = readStore(dataDir);
  const wsRoot = resolveWorkspaceRoot({ ...workspaceHint, store });
  const key = normalizeWorkspaceKey(wsRoot);
  const bucket = store.workspaces[key] ?? defaultWorkspaceBucket(wsRoot);
  return { bucket, workspaceRoot: wsRoot, store };
}

export function ensureDefaultRunFolder(workspaceRoot) {
  const folder = within(within(workspaceRoot, '.runs'), 'hr');
  const handoffs = within(folder, 'handoffs');
  if (!fs.existsSync(handoffs)) {
    fs.mkdirSync(handoffs, { recursive: true });
  }
  const keep = within(handoffs, '.keep');
  if (!fs.existsSync(keep)) {
    fs.writeFileSync(keep, 'The context watch looks here for hand-off files.\n', 'utf8');
  }
  return folder;
}

export function seeHandoffSync(hrState) {
  if (!hrState || hrState.phase !== 'nudged' || !hrState.runFolder) return hrState;
  const since = hrState.nudgedAt ?? 0;
  const folder = within(hrState.runFolder, 'handoffs');
  let entries = [];
  try {
    if (!fs.existsSync(folder)) return hrState;
    entries = fs.readdirSync(folder).map((name) => {
      const full = within(folder, name);
      const stat = fs.statSync(full);
      return {
        name,
        kind: stat.isFile() ? 'file' : 'dir',
        mtimeMs: stat.mtimeMs,
      };
    });
  } catch {
    return hrState;
  }
  const newest = entries
    .filter((f) => f.kind === 'file' && f.name.toLowerCase().endsWith('.md') && f.mtimeMs > since)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
  if (!newest) return hrState;
  const handoffPath = within(folder, newest.name);
  return {
    ...hrState,
    handoffPath,
    handoffAt: newest.mtimeMs,
    workedSince: undefined,
    isStale: undefined,
    handsOffNow: undefined,
    phase: 'ready',
  };
}

export function askFresh(hrState) {
  return {
    ...hrState,
    phase: 'armed',
    handsOffNow: true,
    handoffPath: undefined,
    handoffAt: undefined,
    workedSince: undefined,
    isStale: undefined,
  };
}

export function armWatch({
  dataDir,
  workspaceRoot,
  runFolder = '',
  mode,
  threshold,
  workflowDoc,
  windowTokens,
  conversationId,
  now = Date.now(),
}) {
  if (mode !== undefined && mode !== 'nudge' && mode !== 'auto') {
    return `HR: unknown mode ${mode}; use nudge or auto. The watch is unchanged.`;
  }
  if (threshold !== undefined && !isThreshold(threshold)) {
    return 'HR: threshold must be a whole number from 1 to 100';
  }
  if (windowTokens !== undefined && (typeof windowTokens !== 'number' || !Number.isInteger(windowTokens) || windowTokens < 1000)) {
    return 'HR: windowTokens must be an integer >= 1000';
  }
  if (workflowDoc !== undefined && typeof workflowDoc !== 'string') {
    return 'HR: workflowDoc must be a path';
  }
  const doc = typeof workflowDoc === 'string' && workflowDoc.trim() !== '' ? workflowDoc.trim() : undefined;
  if (doc !== undefined && !isSafePath(doc)) {
    return unsafePathText('workflowDoc');
  }

  let folder = typeof runFolder === 'string' ? runFolder.trim() : '';
  const snap = getWorkspaceSnapshot(dataDir, { workspaceRoot, runFolder: folder });
  const wsRoot = snap.workspaceRoot;
  const current = snap.bucket.hr ?? defaultHrState();

  // Mid-run modification with no folder argument while watch is already on.
  if (folder === '' && isOn(current)) {
    if (doc !== undefined && !fs.existsSync(doc)) {
      return `HR: no file at ${doc}`;
    }
    const wanted = mode === undefined ? undefined : mode === 'auto' ? 'auto' : 'nudge';
    const { result } = mutateWorkspace(dataDir, { workspaceRoot: wsRoot }, (bucket) => {
      const cur = bucket.hr ?? defaultHrState();
      if (!isOn(cur)) return 'HR: the watch changed while this ran. It is unchanged; try again.';
      const asked = {
        ...(wanted === undefined ? {} : { mode: wanted }),
        ...(isThreshold(threshold) ? { threshold } : {}),
        ...(doc === undefined ? {} : { workflowDoc: doc }),
        ...(windowTokens === undefined ? {} : { windowTokens }),
      };
      let changed = { ...cur, ...asked };
      if (changed.phase === 'ready' && modeOf(changed) === 'auto' && isStaleHandoff(changed, now)) {
        changed = askFresh(changed);
      }
      bucket.hr = changed;
      if (windowTokens !== undefined) {
        bucket.gauge = { ...(bucket.gauge ?? {}), window: windowTokens };
      }
      bucket.updatedAt = now;
      return armedText(changed.runFolder, changed);
    });
    return result;
  }

  if (folder === '') {
    try {
      folder = ensureDefaultRunFolder(wsRoot);
    } catch (error) {
      return `HR: the default run folder could not be made: ${error instanceof Error ? error.message : String(error)}. The watch is unchanged.`;
    }
  }
  if (!isSafePath(folder)) return unsafePathText('runFolder');
  if (!fs.existsSync(folder)) return `HR: no folder at ${folder}. The watch stays off.`;
  if (doc !== undefined && !fs.existsSync(doc)) return `HR: no file at ${doc}`;

  const wanted = mode === 'auto' ? 'auto' : 'nudge';
  const targetWs = resolveWorkspaceRoot({ workspaceRoot, runFolder: folder, store: snap.store });

  const { result } = mutateWorkspace(dataDir, { workspaceRoot: targetWs }, (bucket) => {
    const cur = bucket.hr ?? defaultHrState();
    const isWatching = cur.phase === 'armed' || cur.phase === 'nudged';
    const isSameThreshold = threshold === undefined || threshold === cur.threshold;
    const isSameDoc = doc === undefined || doc === cur.workflowDoc;
    const isSameWindow = windowTokens === undefined || windowTokens === cur.windowTokens;
    if (isWatching && cur.runFolder === folder && modeOf(cur) === wanted && isSameThreshold && isSameDoc && isSameWindow) {
      return armedText(folder, cur);
    }
    const stored = {
      runFolder: folder,
      phase: 'armed',
      mode: wanted,
      threshold: isThreshold(threshold) ? threshold : HR_THRESHOLD,
      ...(doc === undefined ? {} : { workflowDoc: doc }),
      ...(windowTokens === undefined ? {} : { windowTokens }),
      ...(cur.phase === 'ready' ? { waitsForDrop: true } : {}),
      ...(conversationId || bucket.activeConversationId
        ? { sourceConversationId: conversationId ?? bucket.activeConversationId }
        : {}),
    };
    bucket.hr = stored;
    if (windowTokens !== undefined) {
      bucket.gauge = { ...(bucket.gauge ?? {}), window: windowTokens };
    }
    bucket.updatedAt = now;
    return armedText(folder, stored);
  });
  return result;
}

export function disarmWatch({ dataDir, workspaceRoot, now = Date.now() }) {
  const { result } = mutateWorkspace(dataDir, { workspaceRoot }, (bucket) => {
    const cur = bucket.hr ?? defaultHrState();
    bucket.hr = {
      runFolder: '',
      phase: 'off',
      mode: 'nudge',
      threshold: cur.threshold || HR_THRESHOLD,
    };
    bucket.updatedAt = now;
    return 'HR off';
  });
  return result;
}

export function requestHandoffNow({ dataDir, workspaceRoot, conversationId, now = Date.now() }) {
  let snap = getWorkspaceSnapshot(dataDir, { workspaceRoot });
  const wsRoot = snap.workspaceRoot;
  if (!isOn(snap.bucket.hr)) {
    const armReply = armWatch({ dataDir, workspaceRoot: wsRoot, runFolder: '', conversationId, now });
    snap = getWorkspaceSnapshot(dataDir, { workspaceRoot: wsRoot });
    if (!isOn(snap.bucket.hr)) {
      return { status: 'error', message: armReply, hr: snap.bucket.hr };
    }
  }

  const { result, bucket } = mutateWorkspace(dataDir, { workspaceRoot: wsRoot }, (b) => {
    let cur = b.hr ?? defaultHrState();
    if (cur.phase === 'nudged') {
      cur = seeHandoffSync(cur);
    }
    if (cur.phase === 'ready' && isStaleHandoff(cur, now)) {
      b.hr = askFresh(cur);
      b.updatedAt = now;
      return {
        status: 'requested_stale',
        message:
          'HR: the handoff is stale; a fresh handoff is requested. Once written, start a new conversation in this workspace to auto-resume (or run /hr-resume).',
      };
    }
    if (cur.phase === 'ready' && cur.handoffPath) {
      b.hr = cur;
      b.updatedAt = now;
      return {
        status: 'ready',
        handoffPath: cur.handoffPath,
        message: `HR: handoff ready at ${cur.handoffPath}; start a new conversation in this workspace to auto-resume (or run /hr-resume).`,
      };
    }
    b.hr = {
      ...cur,
      phase: 'armed',
      handsOffNow: true,
      ...(conversationId || b.activeConversationId
        ? { sourceConversationId: conversationId ?? b.activeConversationId }
        : {}),
    };
    b.updatedAt = now;
    return {
      status: 'requested',
      message:
        'HR: handoff requested; write the handoff file now, then start a new conversation in this workspace to auto-resume (or run /hr-resume).',
    };
  });

  return { ...result, hr: bucket.hr };
}

export function windowForModel(modelName, overrideWindow) {
  if (typeof overrideWindow === 'number' && overrideWindow >= 1000) return overrideWindow;
  const envWin = Number(process.env.WORKFLOW_ORCHESTRATOR_CONTEXT_WINDOW);
  if (Number.isInteger(envWin) && envWin >= 1000) return envWin;
  const m = String(modelName ?? '').toLowerCase();
  if (
    m.includes('gemini') ||
    m.includes('neon') ||
    m.includes('carbon') ||
    m.includes('hydrogen') ||
    m === 'pro' ||
    m === 'flash' ||
    m === 'flash_lite'
  ) {
    return 1_000_000;
  }
  return 200_000;
}

function extractTokensFromTranscriptTail(content) {
  const lines = content.trim().split('\n');
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 30); i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      const usage = obj?.usage ?? obj?.tokenUsage ?? obj?.usageMetadata ?? obj;
      const candidates = [
        usage?.promptTokenCount,
        usage?.totalTokenCount,
        usage?.inputTokens,
        usage?.totalTokens,
        typeof usage?.input_tokens === 'number'
          ? usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
          : undefined,
      ];
      for (const value of candidates) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          return Math.round(value);
        }
      }
    } catch {
      // Ignore malformed or partial line.
    }
  }
  return undefined;
}

export function estimateContextGauge({ transcriptPath, modelName, windowTokens }) {
  const win = windowForModel(modelName, windowTokens);
  if (!transcriptPath || typeof transcriptPath !== 'string') {
    return { window: win };
  }
  try {
    let resolvedPath = transcriptPath;
    if (resolvedPath.startsWith('file://')) {
      resolvedPath = new URL(resolvedPath).pathname;
    }
    if (!fs.existsSync(resolvedPath)) return { window: win };
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile()) return { window: win };

    // Read up to the last 64 KiB to check for exact usage metadata before byte fallback.
    const tailBytes = Math.min(stat.size, 65_536);
    let reportedTokens;
    if (tailBytes > 0) {
      const fd = fs.openSync(resolvedPath, 'r');
      try {
        const buf = Buffer.alloc(tailBytes);
        fs.readSync(fd, buf, 0, tailBytes, stat.size - tailBytes);
        reportedTokens = extractTokensFromTranscriptTail(buf.toString('utf8'));
      } finally {
        fs.closeSync(fd);
      }
    }

    const tokens = reportedTokens ?? Math.max(1, Math.round(stat.size / 4));
    const percent = Math.min(100, (tokens / win) * 100);
    return { window: win, tokens, percent };
  } catch {
    return { window: win };
  }
}

export function blankAgentRow(id, at) {
  return {
    id,
    description: '',
    type: '',
    name: undefined,
    model: '',
    status: 'running',
    activity: '',
    tokensIn: 0,
    tokensOut: 0,
    context: 0,
    window: undefined,
    steps: 0,
    startedAt: at,
    lastAt: at,
    endedAt: undefined,
  };
}

export function labelOf(row) {
  return row.name ?? (row.description || row.type || row.id);
}

export function orderedAgents(map = {}) {
  return Object.values(map).sort((a, b) => {
    const aDone = DONE_STATUSES.has(a.status) ? 1 : 0;
    const bDone = DONE_STATUSES.has(b.status) ? 1 : 0;
    return aDone - bDone || b.startedAt - a.startedAt;
  });
}

export function pruneAgents(map = {}) {
  const kept = orderedAgents(map).slice(0, MAX_ROWS);
  return Object.fromEntries(kept.map((row) => [row.id, row]));
}

export function rosterRow(row) {
  return {
    name: labelOf(row),
    id: row.id,
    model: row.model,
    status: row.status,
    activity: row.activity,
    tokensIn: row.tokensIn,
    tokensOut: row.tokensOut,
    context: row.context,
    steps: row.steps,
    startedAt: row.startedAt,
    lastAt: row.lastAt,
    endedAt: row.endedAt ?? null,
    window: row.window ?? null,
  };
}

export function familyOfModel(model = '') {
  const m = String(model).toLowerCase();
  if (m.includes('neon')) return { tag: 'NEON', glyph: '◆', color: '#c678dd' };
  if (m.includes('carbon') || m === 'pro' || m.includes('gemini-4-pro')) return { tag: 'CARB', glyph: '●', color: '#61afef' };
  if (m.includes('hydrogen') || m === 'flash') return { tag: 'HYDR', glyph: '▲', color: '#98c379' };
  if (m.includes('flash_lite') || m.includes('lite')) return { tag: 'LITE', glyph: '◇', color: '#56b6c2' };
  if (m.includes('opus')) return { tag: 'OPUS', glyph: '◆', color: '#c678dd' };
  if (m.includes('sonnet')) return { tag: 'SONN', glyph: '●', color: '#61afef' };
  if (m.includes('haiku')) return { tag: 'HAIK', glyph: '▲', color: '#98c379' };
  if (m.includes('inherit')) return { tag: 'INHR', glyph: '◎', color: '#e5c07b' };
  if (m === '') return { tag: '····', glyph: '·', color: '#64748b' };
  return { tag: m.slice(0, 4).toUpperCase(), glyph: '■', color: '#94a3b8' };
}
