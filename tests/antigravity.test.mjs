import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { handleHookEvent } from '../antigravity/hooks.mjs';
import { executeMcpTool, handleJsonRpcMessage } from '../antigravity/mcp-server.mjs';
import {
  HR_STALE_MS,
  armWatch,
  disarmWatch,
  getWorkspaceSnapshot,
  isSafePath,
  isStaleHandoff,
  watchArgs,
} from '../antigravity/state.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-orch-agy-test-'));
  const dataDir = path.join(base, 'plugin-data');
  const wsA = path.join(base, 'repo-a');
  const wsB = path.join(base, 'repo-b');
  fs.mkdirSync(path.join(wsA, '.git'), { recursive: true });
  fs.mkdirSync(path.join(wsB, '.git'), { recursive: true });
  return {
    base,
    dataDir,
    wsA,
    wsB,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

const ALLOWED_ANTIGRAVITY_MANIFEST_KEYS = new Set([
  '$schema',
  'name',
  'displayName',
  'description',
  'version',
  'disabled',
  'logo',
  'suggestedPrompts',
  'skills',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions',
]);

test('manifests coexist cleanly with no root plugin.json and synchronized versions', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'plugin.json')), false, 'root plugin.json must not exist');

  const agy = readJson('.antigravity-plugin/plugin.json');
  const claude = readJson('.claude-plugin/plugin.json');
  const market = readJson('.claude-plugin/marketplace.json');

  assert.equal(agy.$schema, 'https://antigravity.google/schemas/v1/plugin.json');
  for (const key of Object.keys(agy)) {
    assert.ok(ALLOWED_ANTIGRAVITY_MANIFEST_KEYS.has(key), `Unexpected key in .antigravity-plugin/plugin.json: ${key}`);
  }
  assert.match(agy.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(agy.name, claude.name);
  assert.equal(agy.version, claude.version);
  assert.equal(agy.version, market.plugins[0].version);
  assert.equal(agy.license, claude.license);
  assert.ok(Array.isArray(agy.suggestedPrompts) && agy.suggestedPrompts.length <= 3);
  assert.ok(fs.existsSync(path.join(ROOT, agy.logo)), 'logo must exist on disk');

  // Claude Code manifest must not reference antigravity/skills so commands never list twice in Claude Code.
  assert.equal(claude.skills, undefined);
  assert.deepEqual(agy.skills, ['./antigravity/skills']);
});

test('all shared and Antigravity skills have valid frontmatter matching directory names without duplicates', () => {
  const skillRoots = [path.join(ROOT, 'skills'), path.join(ROOT, 'antigravity', 'skills')];
  const seenNames = new Set();

  for (const dir of skillRoots) {
    assert.ok(fs.existsSync(dir), `${dir} should exist`);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(dir, entry.name, 'SKILL.md');
      assert.ok(fs.existsSync(skillFile), `Missing SKILL.md in ${entry.name}`);
      const content = fs.readFileSync(skillFile, 'utf8');
      const fm = content.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
      assert.ok(fm, `Missing YAML frontmatter in ${skillFile}`);
      const nameMatch = fm.match(/^name:\s*(\S+)\s*$/m);
      const descMatch = fm.match(/^description:\s*(.+)$/m);
      assert.equal(nameMatch?.[1], entry.name, `Skill name must match folder in ${skillFile}`);
      assert.ok(descMatch && descMatch[1].trim().length > 0 && descMatch[1].trim().length <= 1024);
      assert.equal(seenNames.has(entry.name), false, `Duplicate skill name across roots: ${entry.name}`);
      seenNames.add(entry.name);
    }
  }

  for (const expected of [
    'workflow-start',
    'workflow-capture',
    'hr-watch',
    'hr-handoff',
    'hr-off',
    'hr-resume',
    'agent-sidebar',
  ]) {
    assert.ok(seenNames.has(expected), `Expected skill ${expected} to be discoverable in Antigravity`);
  }
});

test('hooks.json and mcp_config.json match Antigravity native plugin schemas', () => {
  const hooks = readJson('hooks.json');
  const group = hooks['workflow-orchestrator'];
  assert.ok(group, 'hooks.json should define workflow-orchestrator hook group');

  for (const flatEvent of ['SessionStart', 'PreInvocation', 'Stop']) {
    assert.ok(Array.isArray(group[flatEvent]) && group[flatEvent].length === 1);
    assert.equal(group[flatEvent][0].command, 'node ./antigravity/hooks.mjs');
  }
  for (const groupedEvent of ['PreToolUse', 'PostToolUse']) {
    assert.ok(Array.isArray(group[groupedEvent]) && group[groupedEvent].length === 1);
    assert.equal(typeof group[groupedEvent][0].matcher, 'string');
    assert.equal(group[groupedEvent][0].hooks[0].command, 'node ./antigravity/hooks.mjs');
  }

  // Claude Code's own hooks/hooks.json remains untouched.
  const claudeHooks = readJson('hooks/hooks.json');
  assert.deepEqual(claudeHooks, { modules: ['./register.tsx'] });

  const mcp = readJson('mcp_config.json');
  assert.equal(mcp.mcpServers.orchestrator.command, 'node');
  assert.deepEqual(mcp.mcpServers.orchestrator.args, [
    '${PLUGIN_ROOT}/antigravity/mcp-server.mjs',
    '--data-dir',
    '${PLUGIN_DATA}',
  ]);
});

test('watchArgs and path validation match Claude Code register.tsx semantics', () => {
  assert.deepEqual(watchArgs(''), { runFolder: '' });
  assert.deepEqual(watchArgs('auto'), { runFolder: '', mode: 'auto' });
  assert.deepEqual(watchArgs('auto 65'), { runFolder: '', mode: 'auto', threshold: 65 });
  assert.deepEqual(watchArgs('/my repo/.runs/fleet auto 40 doc=/my repo/docs/my fleet-WORKFLOW.md'), {
    runFolder: '/my repo/.runs/fleet',
    mode: 'auto',
    threshold: 40,
    workflowDoc: '/my repo/docs/my fleet-WORKFLOW.md',
  });
  assert.deepEqual(watchArgs('foo=bar'), { runFolder: '', unknown: 'foo' });

  assert.equal(isSafePath('/abs/path'), true);
  assert.equal(isSafePath('C:\\repo\\.runs\\hr'), true);
  assert.equal(isSafePath('relative/path'), false);
  assert.equal(isSafePath('/bad\npath'), false);
  assert.equal(isSafePath(`/${'a'.repeat(1025)}`), false);
});

test('armWatch defaults, mid-run option updates, safety refusals, and disarmWatch', () => {
  const env = makeTempEnv();
  try {
    // Reject unsafe or missing paths without creating default folders.
    assert.match(
      armWatch({ dataDir: env.dataDir, workspaceRoot: env.wsA, runFolder: 'relative/folder' }),
      /must be an absolute path/,
    );
    assert.equal(fs.existsSync(path.join(env.wsA, '.runs')), false);

    // Default arm creates <repo>/.runs/hr/handoffs/.keep.
    const armed = armWatch({ dataDir: env.dataDir, workspaceRoot: env.wsA, now: 1000 });
    const defaultRun = path.join(env.wsA, '.runs', 'hr');
    assert.equal(armed, `HR armed on ${defaultRun} (nudge, 50%)`);
    assert.equal(fs.existsSync(path.join(defaultRun, 'handoffs', '.keep')), true);

    // Mid-run change without folder updates mode and threshold while preserving runFolder and workflowDoc.
    const docPath = path.join(env.wsA, 'WORKFLOW.md');
    fs.writeFileSync(docPath, '# Workflow\n', 'utf8');
    const withDoc = armWatch({
      dataDir: env.dataDir,
      workspaceRoot: env.wsA,
      mode: 'nudge',
      threshold: 60,
      workflowDoc: docPath,
      now: 2000,
    });
    assert.equal(withDoc, `HR armed on ${defaultRun} (nudge, 60%, doc ${docPath})`);

    const switched = armWatch({
      dataDir: env.dataDir,
      workspaceRoot: env.wsA,
      mode: 'auto',
      now: 3000,
    });
    assert.equal(switched, `HR armed on ${defaultRun} (auto, 60%, doc ${docPath})`);

    assert.equal(disarmWatch({ dataDir: env.dataDir, workspaceRoot: env.wsA, now: 4000 }), 'HR off');
    assert.equal(getWorkspaceSnapshot(env.dataDir, { workspaceRoot: env.wsA }).bucket.hr.phase, 'off');
  } finally {
    env.cleanup();
  }
});

test('full HR lifecycle: threshold Stop nudge -> handoff detection -> SessionStart auto-resume & workspace isolation', () => {
  const env = makeTempEnv();
  try {
    const docPath = path.join(env.wsA, 'WORKFLOW.md');
    fs.writeFileSync(docPath, '# Test Workflow\n', 'utf8');

    armWatch({
      dataDir: env.dataDir,
      workspaceRoot: env.wsA,
      mode: 'auto',
      threshold: 50,
      workflowDoc: docPath,
      windowTokens: 10_000,
      conversationId: 'conv-1',
      now: 10_000,
    });

    // Write a transcript whose reported usage is 6,000 / 10,000 tokens (60% >= 50%).
    const transcript = path.join(env.base, 'transcript-1.jsonl');
    fs.writeFileSync(
      transcript,
      `${JSON.stringify({ step: 1, usage: { promptTokenCount: 6000 } })}\n`,
      'utf8',
    );

    // 1. Stop hook at end of turn nudges the agent to write the handoff file.
    const stop1 = handleHookEvent(
      {
        hookEventName: 'Stop',
        conversationId: 'conv-1',
        workspacePaths: [env.wsA],
        cwd: env.wsA,
        transcriptPath: transcript,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
      },
      { dataDir: env.dataDir, now: 20_000 },
    );

    assert.equal(stop1.decision, 'continue');
    assert.match(stop1.reason, /\[HR\] Context used 60%\. Write the orchestrator handoff to/);
    assert.match(stop1.reason, /Phases run so far/);
    assert.match(stop1.reason, /Next three actions/);

    // 2. Agent writes the handoff file during the continuation turn, then Stop fires with continuationActive: true.
    const handoffsDir = path.join(env.wsA, '.runs', 'hr', 'handoffs');
    const handoffFile = path.join(handoffsDir, 'orchestrator-handoff-20261222-1800.md');
    fs.writeFileSync(handoffFile, '## Phases run so far\n- Phase 1\n\n## Next three actions\n- Step A\n', 'utf8');
    const futureTime = new Date(25_000);
    fs.utimesSync(handoffFile, futureTime, futureTime);

    const stop2 = handleHookEvent(
      {
        hookEventName: 'Stop',
        conversationId: 'conv-1',
        workspacePaths: [env.wsA],
        cwd: env.wsA,
        transcriptPath: transcript,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: true,
      },
      { dataDir: env.dataDir, now: 26_000 },
    );
    assert.deepEqual(stop2, {});

    const readySnap = getWorkspaceSnapshot(env.dataDir, { workspaceRoot: env.wsA });
    assert.equal(readySnap.bucket.hr.phase, 'ready');
    assert.equal(readySnap.bucket.hr.handoffPath, handoffFile);

    // 3. Another turn in conv-1 marks workedSince, and >5 minutes later marks handoff stale.
    handleHookEvent(
      {
        hookEventName: 'Stop',
        conversationId: 'conv-1',
        workspacePaths: [env.wsA],
        cwd: env.wsA,
        transcriptPath: transcript,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
      },
      { dataDir: env.dataDir, now: 27_000 },
    );
    const afterWork = getWorkspaceSnapshot(env.dataDir, { workspaceRoot: env.wsA }).bucket.hr;
    assert.equal(afterWork.workedSince, true);
    assert.equal(isStaleHandoff(afterWork, 25_000 + HR_STALE_MS + 1000), true);

    // 4. Starting a new conversation in a DIFFERENT workspace (wsB) must NOT inject wsA's resume prompt.
    const otherWsStart = handleHookEvent(
      {
        hookEventName: 'SessionStart',
        conversationId: 'conv-other-repo',
        workspacePaths: [env.wsB],
        cwd: env.wsB,
      },
      { dataDir: env.dataDir, now: 30_000 },
    );
    assert.deepEqual(otherWsStart, {});

    // 5. Starting a new conversation (conv-2) in the SAME workspace (wsA) auto-injects the successor prompt and re-arms.
    const successorStart = handleHookEvent(
      {
        hookEventName: 'SessionStart',
        conversationId: 'conv-2',
        workspacePaths: [env.wsA],
        cwd: env.wsA,
      },
      { dataDir: env.dataDir, now: 31_000 },
    );
    const injected = successorStart?.injectSteps?.[0]?.systemMessage?.systemMessage;
    assert.ok(injected, 'SessionStart should inject a systemMessage resume prompt');
    assert.match(injected, /^\[HR\] Successor start\. Read /);
    assert.ok(injected.includes(handoffFile));
    assert.ok(injected.includes(docPath));

    const rearmed = getWorkspaceSnapshot(env.dataDir, { workspaceRoot: env.wsA }).bucket.hr;
    assert.equal(rearmed.phase, 'armed');
    assert.equal(rearmed.waitsForDrop, true);
    assert.equal(rearmed.sourceConversationId, 'conv-2');
  } finally {
    env.cleanup();
  }
});

test('subagent and swarm hooks populate the agents roster tool accurately', () => {
  const env = makeTempEnv();
  try {
    // Spawn two subagents in one invoke_subagent call.
    handleHookEvent(
      {
        hookEventName: 'PreToolUse',
        conversationId: 'root-1',
        workspacePaths: [env.wsA],
        modelName: 'gemini-4-neon',
        toolCall: {
          id: 'tc-1',
          name: 'invoke_subagent',
          args: {
            Subagents: [
              { TypeName: 'self', Role: 'Planner 42', Model: 'pro', Prompt: 'Draft plan for item 42' },
              { TypeName: 'research', Role: 'Codebase Scout', Model: 'flash', Prompt: 'Inspect auth module' },
            ],
          },
        },
      },
      { dataDir: env.dataDir, now: 1000 },
    );

    handleHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'root-1',
        workspacePaths: [env.wsA],
        toolCall: {
          id: 'tc-1',
          name: 'invoke_subagent',
          args: {},
        },
        result: JSON.stringify([
          { conversationId: 'sub-plan-42' },
          { conversationId: 'sub-scout-1' },
        ]),
      },
      { dataDir: env.dataDir, now: 2000 },
    );

    // Sync live state via manage_subagents list and kill one subagent.
    handleHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'root-1',
        workspacePaths: [env.wsA],
        toolCall: {
          id: 'tc-2',
          name: 'manage_subagents',
          args: { Action: 'list' },
        },
        result: JSON.stringify([
          {
            conversationId: 'sub-plan-42',
            role: 'Planner 42',
            type: 'self',
            state: 'running',
            stateDetail: 'view_file: Reading WORKFLOW.md',
          },
          {
            conversationId: 'sub-scout-1',
            role: 'Codebase Scout',
            type: 'research',
            state: 'idle',
          },
        ]),
      },
      { dataDir: env.dataDir, now: 5000 },
    );

    handleHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'root-1',
        workspacePaths: [env.wsA],
        toolCall: {
          id: 'tc-3',
          name: 'manage_subagents',
          args: { Action: 'kill', ConversationIds: ['sub-scout-1'] },
        },
      },
      { dataDir: env.dataDir, now: 6000 },
    );

    const mcpRes = executeMcpTool('agents', { workspaceRoot: env.wsA }, { dataDir: env.dataDir, now: 7000 });
    const rows = JSON.parse(mcpRes.content[0].text);
    assert.equal(rows.length, 2);
    // Running agents sort ahead of done/killed ones.
    assert.equal(rows[0].id, 'sub-plan-42');
    assert.equal(rows[0].name, 'Planner 42');
    assert.equal(rows[0].status, 'running');
    assert.equal(rows[0].activity, 'view_file: Reading WORKFLOW.md');
    assert.equal(rows[1].id, 'sub-scout-1');
    assert.equal(rows[1].status, 'killed');
    assert.equal(rows[1].endedAt, 6000);
  } finally {
    env.cleanup();
  }
});

test('hooks.mjs CLI subprocess reads stdin JSON and writes valid protojson stdout', () => {
  const env = makeTempEnv();
  try {
    const proc = spawnSync('node', [path.join(ROOT, 'antigravity', 'hooks.mjs')], {
      cwd: ROOT,
      env: { ...process.env, PLUGIN_DATA: env.dataDir },
      input: JSON.stringify({
        hookEventName: 'SessionStart',
        conversationId: 'cli-subproc-1',
        workspacePaths: [env.wsA],
        cwd: env.wsA,
      }),
      encoding: 'utf8',
    });
    assert.equal(proc.status, 0);
    assert.deepEqual(JSON.parse(proc.stdout.trim()), {});
  } finally {
    env.cleanup();
  }
});

test('mcp-server.mjs handles JSON-RPC initialize, UI resource read, and tool calls over stdio subprocess', async () => {
  const env = makeTempEnv();
  try {
    // Also verify direct handler for resources/read.
    const uiRead = handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 99,
        method: 'resources/read',
        params: { uri: 'ui://workflow-orchestrator/agents-pane.html' },
      },
      { dataDir: env.dataDir },
    );
    assert.equal(uiRead.result.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.match(uiRead.result.contents[0].text, /ui\/initialize/);
    assert.match(uiRead.result.contents[0].text, /ui\/notifications\/initialized/);

    // Spawn real stdio server process and exchange NDJSON requests.
    const child = spawn(
      'node',
      [path.join(ROOT, 'antigravity', 'mcp-server.mjs'), '--data-dir', env.dataDir],
      { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const responses = [];
    let stdoutBuf = '';
    const waitForCount = (count) =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${count} MCP responses`)), 5000);
        const check = () => {
          if (responses.length >= count) {
            clearTimeout(timeout);
            resolve();
          }
        };
        child.stdout.on('data', (chunk) => {
          stdoutBuf += chunk.toString('utf8');
          let idx;
          while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
            const line = stdoutBuf.slice(0, idx).trim();
            stdoutBuf = stdoutBuf.slice(idx + 1);
            if (line) responses.push(JSON.parse(line));
          }
          check();
        });
        check();
      });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } },
          clientInfo: { name: 'antigravity-test', version: '2.0.0' },
        },
      })}\n`,
    );
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'hr_watch', arguments: { workspaceRoot: env.wsA, threshold: 45 } },
      })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'agents', arguments: { workspaceRoot: env.wsA } },
      })}\n`,
    );

    await waitForCount(4);
    child.kill();

    assert.equal(responses[0].id, 1);
    assert.ok(responses[0].result.capabilities.extensions['io.modelcontextprotocol/ui']);

    const tools = responses[1].result.tools;
    const agentsTool = tools.find((t) => t.name === 'agents');
    assert.equal(agentsTool._meta.ui.resourceUri, 'ui://workflow-orchestrator/agents-pane.html');
    assert.equal(agentsTool._meta['com.google.antigravity/ui'].entrypoints[0].type, 'aux_pane');

    assert.match(responses[2].result.content[0].text, /HR armed on .* \(nudge, 45%\)/);
    assert.deepEqual(JSON.parse(responses[3].result.content[0].text), []);
    assert.equal(responses[3].result.structuredContent.hr.threshold, 45);
  } finally {
    env.cleanup();
  }
});
