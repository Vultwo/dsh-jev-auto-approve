import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, readLastUserMessage, readSandboxPolicy } from '../lib/index.js';

function makeCtx() {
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
      return name === 'commands' ? commandService : undefined;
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
  security_mode: { type: 'noul', noul: 0.04 },
  authorized: { type: 'noul', noul: 0.91 },
};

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
        security_mode: { type: 'noul', noul: 0.04 },
        authorized: { type: 'noul', noul: 0.1 },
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

test('the review state carries the user message and the sandbox policy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jev-auto-approve-'));
  let reviewed;
  try {
    await withServer(
      (parsed) => {
        reviewed = parsed.state;
        return passingAnswers;
      },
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
        const request = fakeRequest();
        request.agent.session = sessionOf([
          human('Please install the plugin.'),
          runtimeContext([{ name: 'sandbox:policy', text: 'Current DSH file policy: workspace-write.' }]),
          timeContext('Time sampled.'),
          toolCall('call_1'),
        ]);
        await listeners.get('approval/request')(request, async () => 'unavailable');
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.equal(reviewed.userMessage, 'Please install the plugin.');
  assert.equal(reviewed.sandboxPolicy, 'Current DSH file policy: workspace-write.');
});

test('the client registers the key page as a Settings section with an icon', async () => {
  let definition;
  globalThis.window = { __ModuleLoader__: { load: (value) => { definition = value; } } };
  try {
    await import(new URL('../client.js', import.meta.url));
    assert.ok(definition, 'client.js registers with the module loader');
    assert.equal(definition.id, 'dsh-jev-auto-approve');
    const registrations = [];
    const plugin = definition.factory(() => ({ createElement: () => null }));
    const ctx = {
      locale: { bind: () => (key) => key, register: () => () => {} },
      effect: (fn) => fn(),
      slots: {
        inject: (_name, callback) => callback(),
        register: (options, component) => {
          registrations.push({ options, component });
          return () => {};
        },
      },
      remote: { credentials: {} },
    };
    plugin.apply(ctx);

    const section = registrations.find((entry) => entry.options.name === 'settings.section');
    assert.ok(section, 'a settings.section entry is registered');
    assert.equal(section.options.id, 'jev-auto-approve');
    assert.equal(section.options.order, 32);
    assert.equal(typeof section.options.label, 'function');
    assert.equal(section.options.locale, 'jevAutoApprove');

    const icon = registrations.find((entry) => entry.options.name === 'settings.section.icon');
    assert.ok(icon, 'the navigation glyph is registered for the same id');
    assert.equal(icon.options.id, 'jev-auto-approve');

    const row = registrations.find((entry) => entry.options.name === 'plugins.row.config');
    assert.ok(row, 'the Plugins row keeps its configure page');
    assert.equal(row.options.key, 'dsh-jev-auto-approve#jev-auto-approve');
    assert.equal(row.component, section.component, 'both entry points render the same page');
  } finally {
    delete globalThis.window;
  }
});
