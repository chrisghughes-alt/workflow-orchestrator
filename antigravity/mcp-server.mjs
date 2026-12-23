#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  armWatch,
  defaultHrState,
  disarmWatch,
  familyOfModel,
  getWorkspaceSnapshot,
  isStaleHandoff,
  modeOf,
  nudgeText,
  orderedAgents,
  requestHandoffNow,
  resolveDataDir,
  resumeText,
  rosterRow,
  seeHandoffSync,
  mutateWorkspace,
  parseCliDataDir,
  publishDataDir,
  unsafePathText,
  isSafePath,
} from './state.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_RESOURCE_URI = 'ui://workflow-orchestrator/agents-pane.html';
const UI_FILE_PATH = path.join(__dirname, 'ui', 'agents-pane.html');
const SERVER_VERSION = '2.5.0';

export function buildToolsList() {
  return [
    {
      name: 'agents',
      description:
        'The agents sidebar as JSON: one row per background subagent or swarm worker with name, id, model, status, activity, tokens, context size and timestamps. In the Antigravity App, also opens or updates the Agents & HR side panel. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute workspace path; defaults to the active workspace.',
          },
        },
      },
      _meta: {
        ui: {
          resourceUri: UI_RESOURCE_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Agents & HR' },
            { type: 'global', title: 'Workflow Orchestrator' },
          ],
        },
      },
    },
    {
      name: 'hr_watch',
      description:
        "Turn on or update the HR context watch. At the threshold percent of context used, a lifecycle hook asks you once to write a hand-off file; opening a new conversation in the same workspace then automatically resumes from that hand-off. Every argument is optional; paths must be absolute.",
      inputSchema: {
        type: 'object',
        properties: {
          runFolder: {
            type: 'string',
            description:
              'Where the hand-off lands (<runFolder>/handoffs/). Left out while a watch is on: keeps its folder and updates only the other arguments given. Left out with no watch on: <repo>/.runs/hr',
          },
          mode: {
            type: 'string',
            enum: ['nudge', 'auto'],
            description: 'nudge (default) or auto',
          },
          threshold: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: 'Percent of context used, 1 to 100, default 50',
          },
          workflowDoc: {
            type: 'string',
            description: 'Absolute path to a workflow document the successor context should read after the hand-off; optional',
          },
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute path of the repository root; inferred automatically when omitted',
          },
          windowTokens: {
            type: 'integer',
            minimum: 1000,
            description: 'Optional override for the model context window size in tokens',
          },
        },
      },
      _meta: {
        ui: {
          visibility: ['model', 'app'],
        },
      },
    },
    {
      name: 'hr_off',
      description: 'Turn the HR context watch off for the workspace.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute workspace path; defaults to the active workspace.',
          },
        },
      },
      _meta: {
        ui: {
          visibility: ['model', 'app'],
        },
      },
    },
    {
      name: 'hr_handoff',
      description:
        'Request an immediate HR hand-off now (arms the default <repo>/.runs/hr watch first if off, and requests a fresh hand-off if the existing one is stale).',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute workspace path; defaults to the active workspace.',
          },
        },
      },
      _meta: {
        ui: {
          visibility: ['model', 'app'],
        },
      },
    },
    {
      name: 'hr_status',
      description:
        'Read the current HR context watch status, context gauge, hand-off path, staleness, and successor resume prompt for the workspace.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute workspace path; defaults to the active workspace.',
          },
        },
      },
      _meta: {
        ui: {
          visibility: ['model', 'app'],
        },
      },
    },
  ];
}

function liveWorkspaceStatus(dataDir, workspaceRoot, now = Date.now()) {
  const { bucket, workspaceRoot: resolvedWs } = mutateWorkspace(
    dataDir,
    { workspaceRoot },
    (b) => {
      let hr = b.hr ?? defaultHrState();
      if (hr.phase === 'nudged') {
        hr = seeHandoffSync(hr);
      }
      if (hr.phase === 'ready' && isStaleHandoff(hr, now) && !hr.isStale) {
        hr = { ...hr, isStale: true };
      }
      b.hr = hr;
    },
  );
  return { bucket, workspaceRoot: resolvedWs };
}

export function executeMcpTool(name, args = {}, { dataDir = resolveDataDir(), now = Date.now() } = {}) {
  const workspaceRoot =
    typeof args?.workspaceRoot === 'string' && args.workspaceRoot.trim() !== '' ? args.workspaceRoot.trim() : undefined;
  // Refused before any folder is made or anything is stored under it.
  if (workspaceRoot !== undefined && !isSafePath(workspaceRoot)) {
    return { isError: true, content: [{ type: 'text', text: unsafePathText('workspaceRoot') }] };
  }

  if (name === 'agents') {
    const { bucket, workspaceRoot: wsRoot } = liveWorkspaceStatus(dataDir, workspaceRoot, now);
    const ordered = orderedAgents(bucket.agents ?? {});
    const plainRows = ordered.map(rosterRow);
    const uiRows = ordered.map((row) => ({
      ...rosterRow(row),
      description: row.description || '',
      type: row.type || '',
      family: familyOfModel(row.model),
    }));
    const hr = bucket.hr ?? defaultHrState();
    return {
      content: [{ type: 'text', text: JSON.stringify(plainRows) }],
      structuredContent: {
        workspaceRoot: wsRoot,
        now,
        gauge: bucket.gauge ?? { window: 200_000 },
        hr: {
          ...hr,
          mode: modeOf(hr),
          isStale: isStaleHandoff(hr, now) || Boolean(hr.isStale),
        },
        agents: uiRows,
      },
    };
  }

  if (name === 'hr_watch') {
    const runFolder = typeof args?.runFolder === 'string' ? args.runFolder : '';
    const mode = typeof args?.mode === 'string' ? args.mode : undefined;
    const reply = armWatch({
      dataDir,
      workspaceRoot,
      runFolder,
      mode,
      threshold: args?.threshold,
      workflowDoc: args?.workflowDoc,
      windowTokens: args?.windowTokens,
      now,
    });
    const { bucket } = getWorkspaceSnapshot(dataDir, { workspaceRoot, runFolder });
    return {
      content: [{ type: 'text', text: reply }],
      structuredContent: { message: reply, hr: bucket.hr },
    };
  }

  if (name === 'hr_off') {
    const reply = disarmWatch({ dataDir, workspaceRoot, now });
    return {
      content: [{ type: 'text', text: reply }],
      structuredContent: { message: reply },
    };
  }

  if (name === 'hr_handoff') {
    const outcome = requestHandoffNow({ dataDir, workspaceRoot, now });
    const hr = outcome.hr ?? defaultHrState();
    const promptInstruction =
      outcome.status === 'requested' || outcome.status === 'requested_stale'
        ? `\n\n${nudgeText(undefined, hr.runFolder, hr.workflowDoc)}`
        : '';
    return {
      content: [{ type: 'text', text: `${outcome.message}${promptInstruction}` }],
      structuredContent: outcome,
    };
  }

  if (name === 'hr_status') {
    const { bucket, workspaceRoot: wsRoot } = liveWorkspaceStatus(dataDir, workspaceRoot, now);
    const hr = bucket.hr ?? defaultHrState();
    const stale = isStaleHandoff(hr, now) || Boolean(hr.isStale);
    const resumePrompt =
      hr.handoffPath && fs.existsSync(hr.handoffPath) ? resumeText(hr.handoffPath, hr) : undefined;
    const payload = {
      workspaceRoot: wsRoot,
      hr: {
        ...hr,
        mode: modeOf(hr),
        isStale: stale,
      },
      gauge: bucket.gauge ?? { window: 200_000 },
      resumePrompt,
      nudgePrompt: hr.runFolder ? nudgeText(bucket.gauge?.percent, hr.runFolder, hr.workflowDoc) : undefined,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
}

export function handleJsonRpcMessage(msg, options = {}) {
  if (!msg || typeof msg !== 'object') return null;

  // Notifications carry no id and expect no response.
  if (msg.id === undefined || msg.id === null) {
    return null;
  }

  const { id, method, params } = msg;

  if (method === 'initialize') {
    const clientVersion =
      typeof params?.protocolVersion === 'string' && params.protocolVersion
        ? params.protocolVersion
        : '2025-06-18';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: clientVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
          extensions: {
            'io.modelcontextprotocol/ui': {
              mimeTypes: ['text/html;profile=mcp-app'],
            },
          },
        },
        serverInfo: {
          name: 'workflow-orchestrator',
          version: SERVER_VERSION,
        },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: buildToolsList(),
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments ?? {};
    let result;
    try {
      result = executeMcpTool(toolName, toolArgs, options);
    } catch (error) {
      // A tool that throws (a read-only or full disk) still answers, as a failed tool call.
      const reason = error instanceof Error ? error.message : String(error);
      result = { isError: true, content: [{ type: 'text', text: `HR: ${toolName} failed: ${reason}` }] };
    }
    return {
      jsonrpc: '2.0',
      id,
      result,
    };
  }

  if (method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: UI_RESOURCE_URI,
            name: 'Agents & HR Side Panel',
            description: 'Interactive background agents roster and HR context-watch controls for Antigravity App.',
            mimeType: 'text/html;profile=mcp-app',
            _meta: {
              ui: {
                csp: {},
                prefersBorder: false,
              },
            },
          },
        ],
      },
    };
  }

  if (method === 'resources/read') {
    const uri = params?.uri;
    if (uri !== UI_RESOURCE_URI) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32602,
          message: `Unknown resource URI: ${uri}`,
        },
      };
    }
    const html = fs.readFileSync(UI_FILE_PATH, 'utf8');
    return {
      jsonrpc: '2.0',
      id,
      result: {
        contents: [
          {
            uri: UI_RESOURCE_URI,
            mimeType: 'text/html;profile=mcp-app',
            text: html,
            _meta: {
              ui: {
                csp: {},
                prefersBorder: false,
              },
            },
          },
        ],
      },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}

function startStdioServer(dataDir) {
  let buffer = Buffer.alloc(0);
  let framingMode = 'ndjson'; // Switches to 'content-length' if client sends LSP-style headers.

  const send = (responseObj) => {
    if (!responseObj) return;
    const json = JSON.stringify(responseObj);
    if (framingMode === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  // Every request gets a reply. One that makes the handler throw gets a JSON-RPC internal error
  // with its id; swallowed, the client would wait for it until its own timeout.
  const dispatch = (text) => {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return; // Not JSON: there is no id to answer.
    }
    try {
      send(handleJsonRpcMessage(msg, { dataDir }));
    } catch (error) {
      if (msg && typeof msg === 'object' && msg.id !== undefined && msg.id !== null) {
        const reason = error instanceof Error ? error.message : String(error);
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `Internal error: ${reason}` } });
      }
    }
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      // Skip leading CR/LF whitespace between messages in ndjson mode.
      const firstChar = buffer[0];
      if (firstChar === 0x0d || firstChar === 0x0a) {
        buffer = buffer.subarray(1);
        continue;
      }

      const preview = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii');
      if (/^Content-Length:/i.test(preview)) {
        framingMode = 'content-length';
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const headerText = buffer.subarray(0, headerEnd).toString('ascii');
        const match = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!match) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const contentLen = Number(match[1]);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + contentLen) return;
        const bodyText = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        buffer = buffer.subarray(bodyStart + contentLen);
        dispatch(bodyText);
        continue;
      }

      // Standard MCP stdio newline-delimited JSON.
      const newlineIdx = buffer.indexOf(0x0a);
      if (newlineIdx === -1) return;
      const line = buffer.subarray(0, newlineIdx).toString('utf8').trim();
      buffer = buffer.subarray(newlineIdx + 1);
      if (!line) continue;
      dispatch(line);
    }
  };

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    drainBuffer();
  });
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const dataDir = resolveDataDir(parseCliDataDir());
  publishDataDir(dataDir);
  startStdioServer(dataDir);
}
