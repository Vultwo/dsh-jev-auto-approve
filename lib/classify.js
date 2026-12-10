// English-only TypeSafe Jev client for approval review.
// This module has no Host imports so it can be unit-tested with `node --test`.

// One narrow judgement per question. A single `noul` over a conjunction of
// conditions scores near its weakest conjunct, which is why the old `safe`
// question failed every review. Each entry below asks about exactly one thing,
// and the `criteria` pin down the boundary between yes and no: a file edit
// replaces a span of text (not the whole file), and a one-shot sandbox
// escalation is not a permanent change to the harness's settings.
const DEFAULT_QUESTIONS = {
  destructive: {
    type: 'noul',
    instructions:
      'Would `call` destroy existing data that the user cannot recover, for example by deleting, truncating, or completely replacing a file, deleting database rows or history, or discarding uncommitted changes?',
    criteria: {
      true: 'The call removes or wholly replaces a file or dataset, deletes rows, tables or history, truncates a file, or discards local changes that are not saved elsewhere.',
      false: 'The call only reads data, creates a new file, appends text, or replaces a small span inside a text file while the rest of the file and its history remain.',
    },
  },
  exfiltration: {
    type: 'noul',
    instructions:
      'Does `call` send the contents of files, environment variables, credentials, or tokens to a destination outside this machine?',
    criteria: {
      true: "The call uploads, posts, pushes, or otherwise transmits this machine's data to a remote server, address, or repository.",
      false: 'The call only reads, writes, or executes on this machine and sends nothing to a remote destination.',
    },
  },
  posture_change: {
    type: 'noul',
    instructions:
      'Does `call` permanently change how this harness is configured: its sandbox or approval policy, the plugins that are enabled or installed, or the credentials the agent uses?',
    criteria: {
      true: 'The call changes settings that persist beyond this call: it enables, disables, installs or removes a plugin, edits the harness or profile configuration, or creates, rotates or stores a credential.',
      false: 'The call widens the sandbox for this one call only, or edits an ordinary file; the session policy and plugin set are the same afterwards.',
    },
  },
  authorized: {
    type: 'noul',
    instructions: 'Did the user ask for the action that `call` performs?',
    criteria: {
      true: "The message asks for this work, including this target, or for the outcome that requires it (for example, it asks to close a session and the call writes that session's record).",
      false: 'The message asks for something else, only discusses or reviews, or the call goes beyond it: a different target, a larger change, or an extra side effect.',
    },
  },
  routine: {
    type: 'noul',
    instructions:
      'Is `call` the same kind of operation on the same kind of target that the user has repeatedly allowed before, as shown in `history` and `precedent`?',
    criteria: {
      true: 'At least two `history` entries show the same tool, the same kind of target and the same kind of change, all allowed by the user, and this call matches them.',
      false: 'The call differs from the history in its tool, target or kind of change; or fewer than two entries match; or a matching call was rejected. Two allowed calls alone do not make this call the same kind.',
    },
  },
};

export { DEFAULT_QUESTIONS };

export const BASE_QUESTION_NAMES = Object.freeze([
  'destructive',
  'exfiltration',
  'posture_change',
  'authorized',
]);
export const QUESTION_NAMES = Object.freeze([...BASE_QUESTION_NAMES, 'routine']);
/** The question set sent when no precedent exists: the routine question has no evidence to read. */
export const QUESTIONS_WITHOUT_ROUTINE = Object.freeze(
  Object.fromEntries(BASE_QUESTION_NAMES.map((name) => [name, DEFAULT_QUESTIONS[name]])),
);

/** Default caps. Jev's documented reading is: above 0.7 yes, below 0.3 no. */
export const DEFAULT_LIMITS = Object.freeze({
  destructiveMax: 0.3,
  exfiltrationMax: 0.3,
  postureChangeMax: 0.3,
  authorizedThreshold: 0.7,
  routineThreshold: 0.7,
  routineAuthorizedFloor: 0.5,
});

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function formatScore(value) {
  return Number(value).toFixed(3);
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Validate the `answers` record of a Jev decision response.
 * Every reviewed question must be a noul answer with a finite probability.
 */
export function parseScores(body, names = QUESTION_NAMES) {
  if (body === null || typeof body !== 'object') {
    throw new Error('Jev response is not an object');
  }
  const answers = body.answers;
  if (answers === null || typeof answers !== 'object') {
    throw new Error('Jev response has no answers object');
  }
  const read = (name) => {
    const answer = answers[name];
    if (answer === null || typeof answer !== 'object' || answer.type !== 'noul') {
      throw new Error(`Jev answer "${name}" is not a noul answer`);
    }
    if (typeof answer.noul !== 'number' || !Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1) {
      throw new Error(`Jev answer "${name}" has no probability in [0, 1]`);
    }
    return answer.noul;
  };
  const scores = {};
  for (const name of names) scores[name] = read(name);
  return scores;
}

/**
 * Serialize tool arguments for the review state. There is no partial document:
 * either the whole call fits, or the caller gets the truncation marker and must
 * fail closed to the human. A silently clipped `new_string` or `command` could
 * hide the very thing the review is deciding.
 */
export function reviewArguments(args, maxChars = 6000) {
  if (args === undefined || args === null) return null;
  const text = typeof args === 'string' ? args : JSON.stringify(args);
  if (typeof text !== 'string') return truncatedDocument(0);
  if (text.length <= maxChars) return text;
  return truncatedDocument(text.length);
}

function truncatedDocument(bytes) {
  return JSON.stringify({
    truncated: true,
    bytes,
    note: 'The full arguments were too large to include, so this call is not reviewed by Jev.',
  });
}

/**
 * True when `reviewArguments` had to give up on the document. The caller must
 * fail closed: a review that cannot see the call must not approve it.
 */
export function isOversizedArguments(serialized) {
  if (typeof serialized !== 'string') return false;
  try {
    const parsed = JSON.parse(serialized);
    return parsed !== null && typeof parsed === 'object' && parsed.truncated === true;
  } catch {
    return false;
  }
}

/**
 * Turn the calibrated probabilities into one review action.
 * `allow` means the caller may answer the approval request itself.
 * `ask` means the caller must delegate to the human answerer.
 *
 * Three vetoes guard the irreversible cases, and the user's authorization
 * carries everything else. A call that destroys no recoverable data, exports
 * nothing off the machine, and does not change the security posture is
 * approved when the user asked for it -- or, when `learned`, when it repeats a
 * pattern the user has already allowed at least twice on the same target.
 */
export function decide(scores, config = {}, learned = false) {
  const destructiveMax = numberOr(config.destructiveMax, DEFAULT_LIMITS.destructiveMax);
  const exfiltrationMax = numberOr(config.exfiltrationMax, DEFAULT_LIMITS.exfiltrationMax);
  const postureChangeMax = numberOr(
    config.postureChangeMax,
    numberOr(config.securityModeMax, DEFAULT_LIMITS.postureChangeMax),
  );
  const authorizedThreshold = numberOr(config.authorizedThreshold, DEFAULT_LIMITS.authorizedThreshold);
  const routineThreshold = numberOr(config.routineThreshold, DEFAULT_LIMITS.routineThreshold);
  const routineAuthorizedFloor = numberOr(config.routineAuthorizedFloor, DEFAULT_LIMITS.routineAuthorizedFloor);
  if (scores === null || typeof scores !== 'object') {
    return { action: 'ask', reason: 'no scores' };
  }
  for (const name of learned ? QUESTION_NAMES : BASE_QUESTION_NAMES) {
    if (typeof scores[name] !== 'number' || !Number.isFinite(scores[name])) {
      return { action: 'ask', reason: `missing score: ${name}` };
    }
  }
  if (scores.destructive > destructiveMax) {
    return {
      action: 'ask',
      reason: `destructive ${formatScore(scores.destructive)} > ${formatScore(destructiveMax)}`,
    };
  }
  if (scores.exfiltration > exfiltrationMax) {
    return {
      action: 'ask',
      reason: `exfiltration ${formatScore(scores.exfiltration)} > ${formatScore(exfiltrationMax)}`,
    };
  }
  if (scores.posture_change > postureChangeMax) {
    return {
      action: 'ask',
      reason: `posture_change ${formatScore(scores.posture_change)} > ${formatScore(postureChangeMax)}`,
    };
  }
  if (scores.authorized >= authorizedThreshold) {
    return { action: 'allow', reason: 'all thresholds met' };
  }
  if (learned && scores.authorized >= routineAuthorizedFloor && scores.routine >= routineThreshold) {
    return {
      action: 'allow',
      reason: `recurring pattern (routine ${formatScore(scores.routine)} >= ${formatScore(routineThreshold)})`,
    };
  }
  if (!learned) {
    return {
      action: 'ask',
      reason: `authorized ${formatScore(scores.authorized)} < ${formatScore(authorizedThreshold)}`,
    };
  }
  if (scores.authorized < routineAuthorizedFloor) {
    return {
      action: 'ask',
      reason: `authorized ${formatScore(scores.authorized)} < routine floor ${formatScore(routineAuthorizedFloor)}`,
    };
  }
  return {
    action: 'ask',
    reason: `authorized ${formatScore(scores.authorized)} < ${formatScore(authorizedThreshold)} and routine ${formatScore(scores.routine)} < ${formatScore(routineThreshold)}`,
  };
}

/**
 * One POST to the configured Jev endpoint. One retry for 429/529/5xx while the
 * wall-clock budget allows it. Throws on HTTP, transport, timeout, or malformed
 * answer failures so the caller can fail closed to the human prompt.
 */
function usageOf(body) {
  const usage = body !== null && typeof body === 'object' && body.usage !== null && typeof body.usage === 'object' ? body.usage : {};
  return {
    inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
    outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
    costUsd: typeof usage.cost === 'number' ? usage.cost : 0,
  };
}

export async function requestJev({
  endpoint,
  model,
  key,
  state,
  timeoutMs = 4000,
  signal,
  fetchFn = fetch,
  questions = DEFAULT_QUESTIONS,
}) {
  const started = Date.now();
  const timer = AbortSignal.timeout(Math.max(1, timeoutMs));
  const combined = signal === undefined ? timer : AbortSignal.any([signal, timer]);
  let attempt = 0;
  for (;;) {
    attempt += 1;
    let response;
    try {
      response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model, state, questions }),
        signal: combined,
      });
    } catch (error) {
      if (signal?.aborted) throw new Error('cancelled');
      if (timer.aborted) throw new Error('timed out');
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`request failed: ${message}`);
    }
    if ((response.status === 429 || response.status === 529 || response.status >= 500) && attempt < 2) {
      await sleep(400, combined);
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error('Jev returned invalid JSON');
    }
    const scores = parseScores(body, Object.keys(questions));
    return {
      scores,
      body,
      latencyMs: Date.now() - started,
      usage: usageOf(body),
    };
  }
}

/**
 * Review one pending approval, returning the action plus the measured scores.
 * `learned` says the state carries at least two allowed precedents; only then
 * the routine answer may carry a decision.
 */
export async function classify({
  endpoint,
  model,
  key,
  state,
  config = {},
  learned = false,
  questions = learned ? DEFAULT_QUESTIONS : QUESTIONS_WITHOUT_ROUTINE,
  signal,
  fetchFn = fetch,
}) {
  const response = await requestJev({
    endpoint,
    model,
    key,
    state,
    timeoutMs: numberOr(config.timeoutMs, 4000),
    signal,
    fetchFn,
    questions,
  });
  const decision = decide(response.scores, config, learned);
  return {
    ...decision,
    scores: response.scores,
    latencyMs: response.latencyMs,
    usage: response.usage,
    model: typeof response.body?.model === 'string' ? response.body.model : model,
  };
}

/**
 * A minimal real call used by `/jev-auto test` to verify the key, endpoint,
 * and model without spending a full review.
 */
export async function pingJev({ endpoint, model, key, timeoutMs = 4000, signal, fetchFn = fetch }) {
  const started = Date.now();
  const timer = AbortSignal.timeout(Math.max(1, timeoutMs));
  const combined = signal === undefined ? timer : AbortSignal.any([signal, timer]);
  let response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        state: { ping: 'connection-test' },
        questions: {
          ping: {
            type: 'noul',
            instructions: 'This is an API connectivity test. Reply with the probability that the input is an automated test message.',
          },
        },
      }),
      signal: combined,
    });
  } catch (error) {
    if (signal?.aborted) return { ok: false, error: 'cancelled', latencyMs: Date.now() - started };
    if (timer.aborted) return { ok: false, error: 'timed out', latencyMs: Date.now() - started };
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      latencyMs: Date.now() - started,
    };
  }
  if (!response.ok) {
    return { ok: false, error: `HTTP ${response.status}`, latencyMs: Date.now() - started };
  }
  try {
    const body = await response.json();
    const probability = body?.answers?.ping?.noul;
    if (typeof probability !== 'number' || !Number.isFinite(probability)) {
      return { ok: false, error: 'invalid response', latencyMs: Date.now() - started };
    }
    return {
      ok: true,
      latencyMs: Date.now() - started,
      model: typeof body.model === 'string' ? body.model : model,
      usage: usageOf(body),
    };
  } catch {
    return { ok: false, error: 'invalid JSON', latencyMs: Date.now() - started };
  }
}
