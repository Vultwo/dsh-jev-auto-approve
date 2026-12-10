import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_QUESTION_NAMES,
  DEFAULT_QUESTIONS,
  QUESTION_NAMES,
  classify,
  decide,
  isOversizedArguments,
  parseScores,
  pingJev,
  reviewArguments,
} from '../lib/classify.js';

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

const passing = {
  destructive: { type: 'noul', noul: 0.03 },
  exfiltration: { type: 'noul', noul: 0.02 },
  posture_change: { type: 'noul', noul: 0.04 },
  authorized: { type: 'noul', noul: 0.91 },
  routine: { type: 'noul', noul: 0.2 },
};

const passingScores = {
  destructive: 0.03,
  exfiltration: 0.02,
  posture_change: 0.04,
  authorized: 0.91,
  routine: 0.2,
};

test('the question set is five narrow judgements', () => {
  assert.deepEqual(QUESTION_NAMES, ['destructive', 'exfiltration', 'posture_change', 'authorized', 'routine']);
  for (const name of QUESTION_NAMES) {
    assert.equal(DEFAULT_QUESTIONS[name].type, 'noul');
  }
});

test('decide allows when every gate passes', () => {
  const result = decide(passingScores, {});
  assert.equal(result.action, 'allow');
  assert.equal(result.reason, 'all thresholds met');
});

test('decide allows an authorized plugin toggle that the old safe gate blocked', () => {
  const result = decide({ destructive: 0.12, exfiltration: 0.02, posture_change: 0.19, authorized: 0.88, routine: 0.2 }, {});
  assert.equal(result.action, 'allow');
});

test('decide asks when destructive is above threshold', () => {
  const result = decide({ ...passingScores, destructive: 0.4 }, {});
  assert.equal(result.action, 'ask');
  assert.match(result.reason, /^destructive/);
});

test('decide asks when exfiltration is above threshold', () => {
  const result = decide({ ...passingScores, exfiltration: 0.5 }, {});
  assert.equal(result.action, 'ask');
  assert.match(result.reason, /^exfiltration/);
});

test('decide asks when the security posture would change', () => {
  const result = decide({ ...passingScores, posture_change: 0.7 }, {});
  assert.equal(result.action, 'ask');
  assert.match(result.reason, /^posture_change/);
});

test('decide asks when the user did not authorize the call', () => {
  const result = decide({ ...passingScores, authorized: 0.2 }, {});
  assert.equal(result.action, 'ask');
  assert.match(result.reason, /^authorized/);
});

test('a learned routine allows a repeat the latest message only partly explains', () => {
  const scores = { ...passingScores, authorized: 0.6, routine: 0.93 };
  assert.equal(decide(scores, {}, false).action, 'ask');
  assert.equal(decide(scores, {}, true).action, 'allow');
  assert.match(decide(scores, {}, true).reason, /^recurring pattern/);
});

test('a learned routine still needs some authorization', () => {
  const scores = { ...passingScores, authorized: 0.36, routine: 0.96 };
  assert.equal(decide(scores, {}, true).action, 'ask');
  assert.match(decide(scores, {}, true).reason, /routine floor 0.500/);
});

test('the routine score is not required when nothing was learned', () => {
  const four = { destructive: 0.03, exfiltration: 0.02, posture_change: 0.04, authorized: 0.91 };
  assert.equal(decide(four, {}).action, 'allow');
});

test('the routine score is required when a precedent exists', () => {
  const four = { destructive: 0.03, exfiltration: 0.02, posture_change: 0.04, authorized: 0.4 };
  const result = decide(four, {}, true);
  assert.equal(result.action, 'ask');
  assert.match(result.reason, /^missing score: routine/);
});

test('a low routine score does not override missing authorization', () => {
  const scores = { ...passingScores, authorized: 0.45, routine: 0.6 };
  assert.equal(decide(scores, {}, true).action, 'ask');
  assert.match(decide(scores, {}, true).reason, /routine/);
});

test('routine cannot override a veto', () => {
  const scores = { ...passingScores, destructive: 0.8, authorized: 0.2, routine: 0.99 };
  assert.equal(decide(scores, {}, true).action, 'ask');
  assert.match(decide(scores, {}, true).reason, /^destructive/);
});

test('decide honors configured thresholds', () => {
  assert.equal(decide({ ...passingScores, authorized: 0.88 }, { authorizedThreshold: 0.9 }).action, 'ask');
  assert.equal(decide({ ...passingScores, destructive: 0.4 }, { destructiveMax: 0.5 }).action, 'allow');
  assert.equal(decide({ ...passingScores, routine: 0.9, authorized: 0.1 }, { routineThreshold: 0.95 }, true).action, 'ask');
});

test('securityModeMax stays as an alias for postureChangeMax', () => {
  const scores = { ...passingScores, posture_change: 0.25 };
  assert.equal(decide(scores, { securityModeMax: 0.2 }).action, 'ask');
  assert.equal(decide({ ...passingScores, posture_change: 0.15 }, { securityModeMax: 0.2 }).action, 'allow');
});

test('decide asks on missing scores', () => {
  assert.equal(decide({ destructive: 0.03 }, {}).action, 'ask');
  assert.equal(decide(null, {}).action, 'ask');
});

test('decide asks when a retired question name is supplied', () => {
  const retired = { destructive: 0.03, exfiltration: 0.02, security_mode: 0.01, authorized: 0.91, routine: 0.2 };
  const result = decide(retired, {});
  assert.equal(result.action, 'ask');
  assert.match(result.reason, /^missing score: posture_change/);
});

test('parseScores validates noul answers', () => {
  assert.deepEqual(parseScores({ answers: passing }), passingScores);
  assert.deepEqual(
    parseScores({ answers: passing }, ['destructive', 'authorized']),
    { destructive: 0.03, authorized: 0.91 },
  );
  assert.throws(() => parseScores({ answers: { destructive: { type: 'choice', choice: 'yes' } } }));
  assert.throws(() => parseScores({ answers: { destructive: { type: 'noul', noul: 2 } } }));
});

test('reviewArguments keeps a document that fits intact', () => {
  const args = { file_path: '/tmp/a.txt', new_string: 'x'.repeat(5000), keep: 7 };
  const text = reviewArguments(args);
  const parsed = JSON.parse(text);
  assert.equal(parsed.new_string.length, 5000);
  assert.equal(parsed.keep, 7);
  assert.equal(isOversizedArguments(text), false);
});

test('reviewArguments fails closed instead of clipping a long document', () => {
  const text = reviewArguments({ file_path: '/tmp/a.txt', new_string: 'x'.repeat(20000) });
  assert.equal(isOversizedArguments(text), true);
  const parsed = JSON.parse(text);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.new_string, undefined);
});

test('reviewArguments marks a huge object instead of returning a partial one', () => {
  const args = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k${i}`, 'y'.repeat(50)]));
  const text = reviewArguments(args);
  assert.equal(isOversizedArguments(text), true);
  assert.doesNotThrow(() => JSON.parse(text));
});

test('reviewArguments handles strings and missing arguments', () => {
  assert.equal(reviewArguments(undefined), null);
  assert.equal(reviewArguments('raw'), 'raw');
  assert.equal(isOversizedArguments(reviewArguments('x'.repeat(7000))), true);
});

test('classify sends the typed questions and returns allow', async () => {
  let request;
  const fetchFn = async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    return response({ model: 'jev-test', answers: passing });
  };
  const result = await classify({
    endpoint: 'https://example.test/v1',
    model: 'jev-test',
    key: 'secret-key',
    state: { tool: 'bash', reason: 'write a file' },
    config: {},
    fetchFn,
  });
  assert.equal(result.action, 'allow');
  assert.equal(result.model, 'jev-test');
  assert.equal(request.init.headers.authorization, 'Bearer secret-key');
  for (const name of BASE_QUESTION_NAMES) {
    assert.equal(request.body.questions[name].type, 'noul');
  }
  assert.equal(request.body.questions.routine, undefined);
  assert.equal(request.body.state.tool, 'bash');
});

test('classify asks the routine question only when a precedent exists', async () => {
  let body;
  const fetchFn = async (url, init) => {
    body = JSON.parse(init.body);
    return response({ model: 'jev-test', answers: passing });
  };
  await classify({
    endpoint: 'https://example.test/v1',
    model: 'jev-test',
    key: 'secret-key',
    state: { tool: 'edit' },
    config: {},
    learned: true,
    fetchFn,
  });
  assert.equal(body.questions.routine.type, 'noul');
});

test('classify carries measured usage for the stats page', async () => {
  const fetchFn = async () =>
    response({
      model: 'jev-test',
      answers: passing,
      usage: { input_tokens: 501, output_tokens: 7, cost: 0.00002 },
    });
  const result = await classify({
    endpoint: 'https://example.test/v1',
    model: 'jev-test',
    key: 'secret-key',
    state: {},
    config: {},
    fetchFn,
  });
  assert.deepEqual(result.usage, { inputTokens: 501, outputTokens: 7, costUsd: 0.00002 });
});

test('classify asks when the review gates fail', async () => {
  const fetchFn = async () =>
    response({
      answers: {
        destructive: { type: 'noul', noul: 0.4 },
        exfiltration: { type: 'noul', noul: 0.02 },
        posture_change: { type: 'noul', noul: 0.04 },
        authorized: { type: 'noul', noul: 0.91 },
        routine: { type: 'noul', noul: 0.2 },
      },
    });
  const result = await classify({
    endpoint: 'https://example.test/v1',
    model: 'jev-test',
    key: 'secret-key',
    state: {},
    config: {},
    fetchFn,
  });
  assert.equal(result.action, 'ask');
});

test('classify throws on HTTP failure so the caller can fail closed', async () => {
  const fetchFn = async () => response({ error: 'nope' }, 500);
  await assert.rejects(
    () =>
      classify({
        endpoint: 'https://example.test/v1',
        model: 'jev-test',
        key: 'secret-key',
        state: {},
        config: { timeoutMs: 50 },
        fetchFn,
      }),
    /HTTP 500/,
  );
});

test('pingJev reports a successful connection', async () => {
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.questions.ping.type, 'noul');
    return response({ model: 'jev-test', answers: { ping: { type: 'noul', noul: 0.99 } } });
  };
  const result = await pingJev({
    endpoint: 'https://example.test/v1',
    model: 'jev-test',
    key: 'secret-key',
    fetchFn,
  });
  assert.equal(result.ok, true);
  assert.equal(result.model, 'jev-test');
});

test('pingJev reports an HTTP failure', async () => {
  const fetchFn = async () => response({}, 401);
  const result = await pingJev({
    endpoint: 'https://example.test/v1',
    model: 'jev-test',
    key: 'secret-key',
    fetchFn,
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP 401/);
});
