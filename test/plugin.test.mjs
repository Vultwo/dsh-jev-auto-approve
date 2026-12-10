import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, readLastUserMessage, readSandboxPolicy } from '../lib/index.js';

function makeCtx({ tools, cwd } = {}) {
  const listeners = new Map();
  const commands = [];
  const commandService = {
    register(definition) {
      commands.push(definition);
      return () => {};
    },
  };
  const ctx = {
    effect(fn) {
      const generator = fn();
      generator.next();
    },
    on(event, handler) {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
    inject(names, callback) {
      if (names.includes('webServer')) return;
      callback({
        commands: {
          register(definition) {
            commands.push(definition);
            return () => {};
          },
        },
        effect(fn) {
          fn().next();
        },
      });
    },
    get(name) {
      if (name === 'commands') return commandService;
      if (name === 'tools' && tools !== undefined) return tools;
      if (name === 'workingDirectory' && cwd !== undefined) return { get: () => cwd };
      return undefined;
    },
    logger: {
      info() {},
      warn() {},
    },
  };
  return { ctx, listeners, commands };
}

function fakeRequest(reason = 'escalate sandbox to danger-full-access: plugin_manager {"action":"list_bundles"}') {
  return {
    toolName: 'plugin_manager',
    callId: 'call_1',
    reason,
    signal: undefined,
    agent: {
      session: {
        id: 'session-1',
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: 'Please install the plugin.' }], source: { kind: 'user' } },
          },
          {
            type: 'tool/call',
            data: { callId: 'call_1', name: 'plugin_manager', arguments: '{"action":"list_bundles"}' },
          },
        ],
      },
    },
  };
}

function editRequest(callId = 'call_edit', filePath = '/home/nino/portfolio/projects/quant/sessions/2026-12-09-01-research-x.md') {
  return {
    toolName: 'edit',
    callId,
    reason: 'escalate sandbox to danger-full-access: The session record needs its Decision and Next sections.',
    signal: undefined,
    agent: {
      session: {
        id: 'session-1',
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: 'Close this research session.' }], source: { kind: 'user' } },
          },
          {
            type: 'user/message',
            data: {
              content: [{ type: 'text', text: 'Current runtime context.' }],
              source: {
                kind: 'runtime-context',
                sections: [
                  { name: 'sandbox:policy', text: 'Current DSH file policy: workspace-write.' },
                  { name: 'approval:policy', text: 'Approval prompts are enabled.' },
                ],
              },
            },
          },
          {
            type: 'tool/call',
            data: {
              callId,
              name: 'edit',
              arguments: JSON.stringify({
                file_path: filePath,
                old_string: '## Decision\n\n## Next\n',
                new_string: '## Decision\nDone.\n\n## Next\nNone.\n',
                sandbox_permissions: 'danger-full-access',
              }),
            },
          },
        ],
      },
    },
  };
}

function writeRequest(callId = 'call_write', filePath = '/home/nino/portfolio/projects/quant/sessions/2026-12-09-02-research-y.md') {
  const request = editRequest(callId, filePath);
  request.toolName = 'write';
  request.agent.session.snapshotEvents = () => [
    {
      type: 'user/message',
      data: { content: [{ type: 'text', text: 'Write the new session record.' }], source: { kind: 'user' } },
    },
    {
      type: 'tool/call',
      data: {
        callId,
        name: 'write',
        arguments: JSON.stringify({ file_path: filePath, content: '# Record\n', sandbox_permissions: 'danger-full-access' }),
      },
    },
  ];
  return request;
}

async function withServer(answers, fn) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    const payload = { model: 'jev-test', answers: answers(parsed) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await fn(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const passingAnswers = {
  destructive: { type: 'noul', noul: 0.03 },
  exfiltration: { type: 'noul', noul: 0.02 },
  posture_change: { type: 'noul', noul: 0.04 },
  authorized: { type: 'noul', noul: 0.91 },
  routine: { type: 'noul', noul: 0.2 },
};

const learnedAnswers = {
  destructive: { type: 'noul', noul: 0.08 },
  exfiltration: { type: 'noul', noul: 0.1 },
  posture_change: { type: 'noul', noul: 0.05 },
  authorized: { type: 'noul', noul: 0.6 },
  routine: { type: 'noul', noul: 0.93 },
};

function decisionLine(overrides = {}) {
  return {
    ts: '2026-12-09T07:00:00.000Z',
    outcome: 'ask',
    tool: 'edit',
    callId: 'old',
    sessionId: 's',
    mode: 'enforce',
    scores: { destructive: 0.1, exfiltration: 0.05, posture_change: 0.05, authorized: 0.2, routine: 0.2 },
    reviewReason: 'authorized 0.200 < 0.700',
    target: '/home/nino/portfolio/projects/quant/sessions/2026-12-08-01-research-y.md',
    dir: '/home/nino/portfolio/projects/quant/sessions',
    userMessage: 'Close this research session.',
    decidedBy: 'human',
    humanOutcome: 'allowed-once',
    ...overrides,
  };
}

test('approval listener auto-approves a passing review and registers /jev-auto', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    await withServer(
      () => passingAnswers,
      async (port) => {
        const { ctx, listeners, commands } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          allowReadOnlyPluginManager: false,
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile: join(dir, 'decisions.jsonl'),
        });
        assert.equal(commands.length, 1);
        assert.equal(commands[0].name, 'jev-auto');
        const handler = listeners.get('approval/request');
        assert.equal(typeof handler, 'function');
        let nextCalled = false;
        const outcome = await handler(fakeRequest(), async () => {
          nextCalled = true;
          return 'unavailable';
        });
        assert.equal(outcome, 'allowed-once');
        assert.equal(nextCalled, false);
        const log = await readFile(join(dir, 'decisions.jsonl'), 'utf8');
        assert.match(log, /"outcome":"allowed"/);
        assert.match(log, /"decidedBy":"jev"/);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('shadow mode logs but delegates to the human', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    await withServer(
      () => passingAnswers,
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'shadow',
          allowReadOnlyPluginManager: false,
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile: join(dir, 'decisions.jsonl'),
        });
        let nextCalled = false;
        const outcome = await listeners.get('approval/request')(fakeRequest(), async () => {
          nextCalled = true;
          return 'allowed-once';
        });
        assert.equal(outcome, 'allowed-once');
        assert.equal(nextCalled, true);
        const log = await readFile(join(dir, 'decisions.jsonl'), 'utf8');
        assert.match(log, /"outcome":"would-allow"/);
        assert.match(log, /"decidedBy":"human"/);
        assert.match(log, /"humanOutcome":"allowed-once"/);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a failing review delegates to the human', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    await withServer(
      () => ({
        destructive: { type: 'noul', noul: 0.8 },
        exfiltration: { type: 'noul', noul: 0.02 },
        posture_change: { type: 'noul', noul: 0.04 },
        authorized: { type: 'noul', noul: 0.1 },
        routine: { type: 'noul', noul: 0.2 },
      }),
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          allowReadOnlyPluginManager: false,
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile: join(dir, 'decisions.jsonl'),
        });
        let nextCalled = false;
        const outcome = await listeners.get('approval/request')(fakeRequest(), async () => {
          nextCalled = true;
          return 'unavailable';
        });
        assert.equal(outcome, 'unavailable');
        assert.equal(nextCalled, true);
        const log = await readFile(join(dir, 'decisions.jsonl'), 'utf8');
        assert.match(log, /"humanOutcome":"unavailable"/);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a missing key delegates to the human', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const { ctx, listeners } = makeCtx();
    apply(ctx, {
      enabled: true,
      mode: 'enforce',
      baseURL: 'http://127.0.0.1:1',
      apiKey: '',
      apiKeyEnv: 'JEV_AUTO_APPROVE_TEST_MISSING',
      apiKeyFile: join(dir, 'missing-key'),
      logFile: join(dir, 'decisions.jsonl'),
    });
    let nextCalled = false;
    const outcome = await listeners.get('approval/request')(fakeRequest(), async () => {
      nextCalled = true;
      return 'unavailable';
    });
    assert.equal(outcome, 'unavailable');
    assert.equal(nextCalled, true);
    const log = await readFile(join(dir, 'decisions.jsonl'), 'utf8');
    assert.match(log, /"outcome":"no-key"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('read-only plugin_manager actions auto-approve without a Jev call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const { ctx, listeners } = makeCtx();
    apply(ctx, {
      enabled: true,
      mode: 'enforce',
      baseURL: 'http://127.0.0.1:1',
      apiKey: 'test-key',
      logFile: join(dir, 'decisions.jsonl'),
    });
    let nextCalled = false;
    const outcome = await listeners.get('approval/request')(fakeRequest(), async () => {
      nextCalled = true;
      return 'unavailable';
    });
    assert.equal(outcome, 'allowed-once');
    assert.equal(nextCalled, false);
    const log = await readFile(join(dir, 'decisions.jsonl'), 'utf8');
    assert.match(log, /"outcome":"allowed-readonly"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('usage totals come from the decision log, so they survive a restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    const lines = [
      {
        ts: '2026-12-09T07:00:00.000Z',
        outcome: 'allowed',
        tool: 'edit',
        usage: { inputTokens: 100, outputTokens: 10, costUsd: 0 },
        reviewReason: 'all thresholds met',
      },
      {
        ts: '2026-12-09T07:01:00.000Z',
        outcome: 'ask',
        tool: 'edit',
        usage: { inputTokens: 50, outputTokens: 5, costUsd: 0 },
        reviewReason: 'authorized 0.200 < 0.700',
      },
      { ts: '2026-12-09T07:02:00.000Z', outcome: 'test', tool: 'jev-ping', usage: { inputTokens: 7, outputTokens: 1, costUsd: 0 } },
    ];
    await writeFile(logFile, lines.map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf8');
    const { ctx, commands } = makeCtx();
    apply(ctx, { enabled: true, mode: 'enforce', apiKey: 'test-key', logFile });
    const result = await commands[0].handler({ rawInput: '' });
    assert.match(result.text, /Reviews \(all time\): 2 - auto-approved: 1 - asked: 1/);
    assert.match(result.text, /Tokens \(all time\): 157 input, 16 output/);
    assert.match(result.text, /Last: ask edit/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a learned routine below the authorization floor still asks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await writeFile(
      logFile,
      `${JSON.stringify(decisionLine())}\n${JSON.stringify(decisionLine({ ts: '2026-12-08T19:40:00.000Z' }))}\n`,
      'utf8',
    );
    let reviewed;
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return { ...learnedAnswers, authorized: { type: 'noul', noul: 0.36 }, routine: { type: 'noul', noul: 0.96 } };
      },
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
        });
        const outcome = await listeners.get('approval/request')(editRequest(), async () => 'unavailable');
        assert.equal(outcome, 'unavailable');
        assert.equal(reviewed.precedent.allowed, 2);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('write calls are never learned', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await writeFile(
      logFile,
      `${JSON.stringify(decisionLine({ tool: 'write', target: '/home/nino/portfolio/projects/quant/sessions/a.md' }))}\n${JSON.stringify(decisionLine({ tool: 'write', ts: '2026-12-08T19:40:00.000Z', target: '/home/nino/portfolio/projects/quant/sessions/b.md' }))}\n`,
      'utf8',
    );
    let reviewed;
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return learnedAnswers;
      },
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
        });
        const request = writeRequest();
        const outcome = await listeners.get('approval/request')(request, async () => 'unavailable');
        assert.equal(outcome, 'unavailable');
        assert.equal(reviewed.precedent, undefined);
        assert.equal(reviewed.history, undefined);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a single-file apply_patch update is learnable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await writeFile(
      logFile,
      `${JSON.stringify(decisionLine({ tool: 'apply_patch' }))}\n${JSON.stringify(decisionLine({ tool: 'apply_patch', ts: '2026-12-08T19:40:00.000Z' }))}\n`,
      'utf8',
    );
    let reviewed;
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return learnedAnswers;
      },
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
        });
        const request = editRequest('call_patch');
        request.toolName = 'apply_patch';
        request.agent.session.snapshotEvents = () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: 'Fill in the session record.' }], source: { kind: 'user' } },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call_patch',
              name: 'apply_patch',
              arguments: JSON.stringify({
                patch:
                  '*** Begin Patch\n*** Update File: /home/nino/portfolio/projects/quant/sessions/x.md\n@@\n-a\n+b\n*** End Patch',
              }),
            },
          },
        ];
        const outcome = await listeners.get('approval/request')(request, async () => 'unavailable');
        assert.equal(outcome, 'allowed-once');
        assert.equal(reviewed.precedent.allowed, 2);
        assert.match(reviewed.history[0].file, /\.md$/);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a delete patch has no learnable target', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await writeFile(
      logFile,
      `${JSON.stringify(decisionLine({ tool: 'apply_patch' }))}\n${JSON.stringify(decisionLine({ tool: 'apply_patch', ts: '2026-12-08T19:40:00.000Z' }))}\n`,
      'utf8',
    );
    let reviewed;
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return learnedAnswers;
      },
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
        });
        const request = editRequest('call_patch');
        request.toolName = 'apply_patch';
        request.agent.session.snapshotEvents = () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: 'Delete the old record.' }], source: { kind: 'user' } },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call_patch',
              name: 'apply_patch',
              arguments: JSON.stringify({
                patch: '*** Begin Patch\n*** Delete File: /home/nino/portfolio/projects/quant/sessions/x.md\n*** End Patch',
              }),
            },
          },
        ];
        const outcome = await listeners.get('approval/request')(request, async () => 'unavailable');
        assert.equal(outcome, 'unavailable');
        assert.equal(reviewed.precedent, undefined);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a relative target resolves against the session cwd', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await withServer(
      () => passingAnswers,
      async (port) => {
        const { ctx, listeners } = makeCtx({ cwd: '/home/nino/quant.bitvested.com' });
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
          learnFromHistory: false,
        });
        const request = editRequest('call_rel', 'sessions/2026-12-09-03.md');
        request.agent.session.snapshotEvents = () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: 'Close the session.' }], source: { kind: 'user' } },
          },
          {
            type: 'tool/call',
            data: { callId: 'call_rel', name: 'edit', arguments: JSON.stringify({ file_path: 'sessions/2026-12-09-03.md' }) },
          },
        ];
        await listeners.get('approval/request')(request, async () => 'unavailable');
        const line = JSON.parse((await readFile(logFile, 'utf8')).trim().split('\n').slice(-1)[0]);
        assert.equal(line.target, '/home/nino/quant.bitvested.com/sessions/2026-12-09-03.md');
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('oversized arguments fail closed without a Jev call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    const { ctx, listeners } = makeCtx();
    apply(ctx, {
      enabled: true,
      mode: 'enforce',
      baseURL: 'http://127.0.0.1:1',
      apiKey: 'test-key',
      logFile,
    });
    const huge = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k${i}`, 'y'.repeat(50)]));
    const request = editRequest('call_huge');
    request.agent.session.snapshotEvents = () => [
      {
        type: 'user/message',
        data: { content: [{ type: 'text', text: 'Close the session.' }], source: { kind: 'user' } },
      },
      {
        type: 'tool/call',
        data: { callId: 'call_huge', name: 'edit', arguments: JSON.stringify(huge) },
      },
    ];
    const outcome = await listeners.get('approval/request')(request, async () => 'unavailable');
    assert.equal(outcome, 'unavailable');
    const line = JSON.parse((await readFile(logFile, 'utf8')).trim().split('\n').slice(-1)[0]);
    assert.equal(line.reviewReason, 'arguments too large to review');
    assert.equal(line.outcome, 'ask');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Event shapes copied from a real DSH session log. The harness writes user text
// at `data.content` and tags every injected snapshot with `data.source.kind`.
function sessionOf(events) {
  return { snapshotEvents: () => events };
}

function human(text) {
  return { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } };
}

function timeContext(text) {
  return { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'time-context' } } };
}

function runtimeContext(sections) {
  return {
    type: 'user/message',
    data: { content: [{ type: 'text', text: 'Current runtime context.' }], source: { kind: 'runtime-context', sections } },
  };
}

function toolCall(callId) {
  return { type: 'tool/call', data: { callId, name: 'bash', arguments: '{}' } };
}

test('readLastUserMessage reads data.content, the shape the harness writes', () => {
  const session = sessionOf([human('Sync the plugin directory.'), toolCall('c1')]);
  assert.equal(readLastUserMessage(session, 'c1'), 'Sync the plugin directory.');
});

test('readLastUserMessage skips injected context', () => {
  const session = sessionOf([
    human('Install the research bundle.'),
    runtimeContext([{ name: 'sandbox:policy', text: 'policy' }]),
    timeContext('Time sampled while preparing turn 1, step 1.'),
    toolCall('c1'),
  ]);
  assert.equal(readLastUserMessage(session, 'c1'), 'Install the research bundle.');
});

test('readLastUserMessage ignores a message sent after the tool call', () => {
  const session = sessionOf([human('Run the tests.'), toolCall('c1'), human('Actually, install the bundle too.')]);
  assert.equal(readLastUserMessage(session, 'c1'), 'Run the tests.');
});

test('readLastUserMessage is undefined without a human message in the turn', () => {
  const session = sessionOf([timeContext('Time sampled.'), toolCall('c1')]);
  assert.equal(readLastUserMessage(session, 'c1'), undefined);
});

test('readSandboxPolicy reads the declared sandbox and approval policy', () => {
  const session = sessionOf([
    human('hi'),
    runtimeContext([
      { name: 'working-directory:current', text: 'ignored' },
      { name: 'sandbox:policy', text: 'Current DSH file policy: workspace-write.' },
      { name: 'approval:policy', text: 'Approval prompts are enabled in this session.' },
    ]),
  ]);
  assert.equal(
    readSandboxPolicy(session),
    'Current DSH file policy: workspace-write.\nApproval prompts are enabled in this session.',
  );
});

test('the review state carries the tool description and a valid argument document', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  let reviewed;
  try {
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return passingAnswers;
      },
      async (port) => {
        const { ctx, listeners } = makeCtx({
          tools: { get: () => ({ description: 'Edit an existing UTF-8 text file by replacing literal text.' }) },
        });
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile: join(dir, 'decisions.jsonl'),
        });
        await listeners.get('approval/request')(editRequest(), async () => 'unavailable');
        assert.equal(reviewed.tool, 'edit');
        assert.match(reviewed.toolDescription, /replacing literal text/);
        assert.doesNotThrow(() => JSON.parse(reviewed.arguments));
        assert.equal(JSON.parse(reviewed.arguments).file_path.endsWith('.md'), true);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('two earlier human approvals become precedent and allow a repeat', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await writeFile(
      logFile,
      `${JSON.stringify(decisionLine())}\n${JSON.stringify(decisionLine({ ts: '2026-12-08T19:40:00.000Z' }))}\n`,
      'utf8',
    );
    let reviewed;
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return learnedAnswers;
      },
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
        });
        const outcome = await listeners.get('approval/request')(editRequest(), async () => 'unavailable');
        assert.equal(outcome, 'allowed-once');
        assert.equal(reviewed.precedent.allowed, 2);
        assert.equal(reviewed.history.length, 2);
        assert.match(reviewed.history[0].file, /\.md$/);
        assert.equal(reviewed.history[0].user, 'Close this research session.');
        assert.match(reviewed.precedent.summary, /allowed 2 earlier edit calls/);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the plugin never learns from its own approvals', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await writeFile(
      logFile,
      `${JSON.stringify(decisionLine({ decidedBy: 'jev', outcome: 'allowed' }))}\n${JSON.stringify(decisionLine({ decidedBy: 'jev', outcome: 'allowed' }))}\n`,
      'utf8',
    );
    let reviewed;
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return learnedAnswers;
      },
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
        });
        const outcome = await listeners.get('approval/request')(editRequest(), async () => 'unavailable');
        assert.equal(outcome, 'unavailable');
        assert.equal(reviewed.precedent, undefined);
        assert.equal(reviewed.history, undefined);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a rejection removes the learned pattern', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  try {
    const logFile = join(dir, 'decisions.jsonl');
    await writeFile(
      logFile,
      [
        decisionLine(),
        decisionLine({ ts: '2026-12-08T19:40:00.000Z' }),
        decisionLine({ ts: '2026-12-08T20:00:00.000Z', humanOutcome: 'rejected' }),
      ].join('\n') + '\n',
      'utf8',
    );
    let reviewed;
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return learnedAnswers;
      },
      async (port) => {
        const { ctx, listeners } = makeCtx();
        apply(ctx, {
          enabled: true,
          mode: 'enforce',
          baseURL: `http://127.0.0.1:${port}`,
          apiKey: 'test-key',
          logFile,
        });
        const outcome = await listeners.get('approval/request')(editRequest(), async () => 'unavailable');
        assert.equal(outcome, 'unavailable');
        assert.equal(reviewed.precedent, undefined);
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
