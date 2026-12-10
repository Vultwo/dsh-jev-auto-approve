import { appendFile, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import {
  DEFAULT_QUESTIONS,
  QUESTIONS_WITHOUT_ROUTINE,
  classify,
  isOversizedArguments,
  pingJev,
  reviewArguments,
} from './classify.js';

export const name = 'jev-auto-approve';

function expandHome(path) {
  if (typeof path !== 'string' || path.length === 0) return path;
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return `${homedir()}/${path.slice(2)}`;
  return path;
}

function keyFromText(raw) {
  for (const line of String(raw).split(/\r?\n/)) {
    const value = line.trim();
    if (value.length === 0 || value.startsWith('#')) continue;
    return value;
  }
  return undefined;
}


function isLoopback(req) {
  const address = req.socket?.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function sendJson(res, status, value, head = false) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(head ? undefined : JSON.stringify(value));
}

function score(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readToolArgs(session, callId) {
  if (callId === undefined) return undefined;
  try {
    const events = session.snapshotEvents();
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event.type !== 'tool/call') continue;
      if (String(event.data?.callId) !== String(callId)) continue;
      const raw = event.data?.arguments;
      if (typeof raw !== 'string') return raw;
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
  } catch {
    // The session log is best-effort evidence; a read failure falls back to the reason text.
  }
  return undefined;
}


const READ_ONLY_PLUGIN_MANAGER_ACTIONS = new Set(['list_plugins', 'list_bundles']);

function isReadOnlyPluginManagerCall(toolName, args) {
  if (toolName !== 'plugin_manager') return false;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return false;
  return READ_ONLY_PLUGIN_MANAGER_ACTIONS.has(args.action);
}

function textBlocksOf(data) {
  const content = Array.isArray(data?.content)
    ? data.content
    : Array.isArray(data?.message?.content)
      ? data.message.content
      : [];
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

// The harness injects context (time samples, runtime snapshots, skill
// catalogues) as `user/message` events too, and tags each one with a
// `source.kind`. Only `kind: "user"` came from the person typing.
function isHumanMessage(data) {
  const kind = data?.source?.kind;
  return kind === undefined || kind === 'user';
}

/**
 * The user's own instruction, scanned backwards from the tool call that is
 * waiting for approval. Injected context is skipped, and nothing after the
 * tool call counts, so a later message cannot retroactively authorize it.
 */
export function readLastUserMessage(session, callId) {
  try {
    const events = session.snapshotEvents();
    let passToolCall = callId === undefined;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (!passToolCall) {
        if (event.type === 'tool/call' && String(event.data?.callId) === String(callId)) {
          passToolCall = true;
        }
        continue;
      }
      if (event.type !== 'user/message') continue;
      const data = event.data ?? {};
      if (!isHumanMessage(data)) continue;
      const text = textBlocksOf(data);
      if (text.length > 0) return text.slice(0, 1200);
    }
  } catch {
    // Optional context; omit it when the session surface cannot be read.
  }
  return undefined;
}

/**
 * The sandbox contract the harness declared for this session, taken from the
 * most recent runtime-context snapshot. It tells Jev what is already permitted
 * without approval, which is the difference between reviewing an escalation
 * and reviewing a routine call.
 */
export function readSandboxPolicy(session) {
  const wanted = new Set(['sandbox:policy', 'approval:policy']);
  try {
    const events = session.snapshotEvents();
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event.type !== 'user/message') continue;
      const source = event.data?.source;
      if (source?.kind !== 'runtime-context') continue;
      const sections = Array.isArray(source.sections) ? source.sections : [];
      const lines = sections
        .filter((section) => wanted.has(section?.name) && typeof section?.text === 'string')
        .map((section) => section.text);
      if (lines.length > 0) return lines.join('\n').slice(0, 800);
    }
  } catch {
    // Optional context; omit it when the session surface cannot be read.
  }
  return undefined;
}

function readCwd(ctx, session) {
  try {
    return ctx.get('workingDirectory')?.get(session);
  } catch {
    return undefined;
  }
}

// The tool's own description, so Jev knows what `edit` or `bash` actually does
// instead of inferring it from the name.
function readToolDescription(ctx, req) {
  try {
    const tools = ctx.get?.('tools') ?? ctx.tools;
    const definition = tools?.get?.(req.toolName, req.agent);
    const description = definition?.description;
    return typeof description === 'string' ? description.slice(0, 600) : null;
  } catch {
    return null;
  }
}

// File edits are the only class this plugin learns a routine from. Shell
// commands and plugin changes keep their own vetoes and are never learned.
const LEARNABLE_TOOLS = new Set(['edit', 'apply_patch']);
const CHANGE_LABEL = {
  edit: 'replaced a short span of text inside the file',
  apply_patch: 'applied a single-file patch that added or updated text',
};

function targetPath(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return undefined;
  for (const key of ['file_path', 'path', 'file']) {
    if (typeof args[key] === 'string' && args[key].length > 0) return args[key];
  }
  // Only a single Update/Add file has a target this plugin can learn a routine
  // for. Multi-file patches, deletions and moves are never learned.
  if (typeof args.patch === 'string') {
    const operations = [...args.patch.matchAll(/^\*\*\* (Update|Add|Delete|Move) File: (.+)$/gm)];
    if (operations.length !== 1) return undefined;
    const [, operation, file] = operations[0];
    if (operation !== 'Update' && operation !== 'Add') return undefined;
    return file.trim();
  }
  return undefined;
}

// `~/portfolio` is symlinked into each checkout, so the same record arrives as
// both `~/portfolio/...` and `<checkout>/sessions/...`. Resolve the directory so
// both views share one precedent.
async function canonicalDir(dir) {
  if (typeof dir !== 'string' || dir.length === 0) return dir;
  try {
    return await realpath(dir);
  } catch {
    return dir;
  }
}

// Tool paths can be relative to the session's working directory; resolve them
// before deriving the folder that precedent is keyed by.
function resolveTarget(path, cwd) {
  if (typeof path !== 'string' || path.length === 0) return path;
  const expanded = expandHome(path);
  if (isAbsolute(expanded)) return expanded;
  return typeof cwd === 'string' && cwd.length > 0 ? resolve(cwd, expanded) : expanded;
}

function dirOf(path) {
  if (typeof path !== 'string') return undefined;
  const index = path.lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : undefined;
}

/**
 * The user's own consent, turned into evidence Jev can read. Only decisions a
 * human made count (`decidedBy: "human"`), so the plugin cannot reinforce its
 * own approvals. Two allowed calls with no rejection on the same tool and
 * folder make a pattern; a single rejection removes it.
 */
function precedentOf(entries, tool, dir) {
  if (!LEARNABLE_TOOLS.has(tool) || typeof dir !== 'string' || dir.length === 0) return undefined;
  const matching = entries.filter((entry) => entry.decidedBy === 'human' && entry.tool === tool && entry.dir === dir);
  const allowed = matching.filter((entry) => entry.humanOutcome === 'allowed-once');
  const rejected = matching.filter((entry) => entry.humanOutcome === 'rejected');
  if (allowed.length < 2 || rejected.length > 0) return undefined;
  return {
    precedent: {
      allowed: allowed.length,
      rejected: rejected.length,
      summary: `The user allowed ${allowed.length} earlier ${tool} calls on files in ${dir}, and rejected ${rejected.length}.`,
    },
    history: allowed.slice(-6).map((entry) => ({
      tool: entry.tool,
      file: typeof entry.target === 'string' ? entry.target.split('/').pop() : null,
      dir: entry.dir,
      change: CHANGE_LABEL[entry.tool] ?? 'changed the file',
      outcome: 'allowed-once',
      user: typeof entry.userMessage === 'string' ? entry.userMessage.slice(0, 200) : null,
      date: typeof entry.ts === 'string' ? entry.ts.slice(0, 10) : null,
    })),
  };
}

const REVIEW_OUTCOMES = new Set(['allowed', 'allowed-readonly', 'would-allow', 'ask', 'error']);

/**
 * Aggregate the decision log into the settings page's usage numbers. The log is
 * the single source of truth, so the totals survive a restart instead of
 * resetting with the process.
 */
function summarizeDecisions(entries) {
  const totals = {
    reviews: 0,
    allowed: 0,
    asked: 0,
    errors: 0,
    noKey: 0,
    testCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    last: null,
  };
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const outcome = entry.outcome;
    if (outcome === 'no-key') totals.noKey += 1;
    else if (outcome === 'test') totals.testCalls += 1;
    else if (REVIEW_OUTCOMES.has(outcome)) {
      totals.reviews += 1;
      if (outcome === 'allowed' || outcome === 'allowed-readonly') totals.allowed += 1;
      else totals.asked += 1;
      if (outcome === 'error') totals.errors += 1;
    } else {
      continue;
    }
    const usage = entry.usage !== null && typeof entry.usage === 'object' ? entry.usage : null;
    if (usage !== null) {
      if (Number.isFinite(usage.inputTokens)) totals.inputTokens += usage.inputTokens;
      if (Number.isFinite(usage.outputTokens)) totals.outputTokens += usage.outputTokens;
      if (Number.isFinite(usage.costUsd)) totals.costUsd += usage.costUsd;
    }
    if (outcome !== 'test' && typeof entry.tool === 'string') {
      totals.last = {
        outcome,
        tool: entry.tool,
        reason:
          typeof entry.reviewReason === 'string'
            ? entry.reviewReason
            : typeof entry.error === 'string'
              ? entry.error
              : undefined,
        scores: entry.scores,
        at: typeof entry.ts === 'string' ? Date.parse(entry.ts) || undefined : undefined,
      };
    }
  }
  return totals;
}

/**
 * Register the approval answerer and the `/jev-auto` command.
 * The plugin answers only approval requests; it never changes the session
 * permission preset or the sandbox mode.
 */
export function apply(ctx, config = {}) {
  let runtimeEnabled = config.enabled !== false;
  let runtimeMode = config.mode === 'shadow' ? 'shadow' : 'enforce';
  const runtime = { startedAt: Date.now() };
  let logCache = { key: null, entries: null, totals: null };
  let warnedNoKey = false;

  async function resolveKey() {
    const direct = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    if (direct.length > 0) return { key: direct, source: 'config' };
    const envName = config.apiKeyEnv || 'TYPESAFE_API_KEY';
    const credentials = ctx.get('credentials');
    if (credentials !== undefined) {
      try {
        const hit = await credentials.resolve(envName);
        if (hit !== undefined && typeof hit.value === 'string' && hit.value.length > 0) {
          return { key: hit.value, source: `credentials:${envName}` };
        }
      } catch {
        // A missing credential record is the normal first-run state.
      }
    }
    const ambient = process.env[envName];
    if (typeof ambient === 'string' && ambient.trim().length > 0) {
      return { key: ambient.trim(), source: `env:${envName}` };
    }
    const file = expandHome(config.apiKeyFile || '~/.dsh/jev-api-key');
    try {
      const key = keyFromText(await readFile(file, 'utf8'));
      if (key !== undefined) return { key, source: `file:${file}` };
    } catch {
      // A missing key file is the normal first-run state.
    }
    return undefined;
  }

  async function appendDecision(entry) {
    try {
      const file = expandHome(config.logFile || '~/.dsh/jev-auto-approve.jsonl');
      await mkdir(dirname(file), { recursive: true });
      await appendFile(file, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, 'utf8');
    } catch (error) {
      ctx.logger.warn(`jev-auto-approve: decision log write failed: ${String(error)}`);
    }
  }

  // Read the tail of the decision log. It is this plugin's only memory, and it
  // stays local; a malformed line is skipped rather than failing the review.
  async function readDecisions(limit = 4000) {
    try {
      const file = expandHome(config.logFile || '~/.dsh/jev-auto-approve.jsonl');
      const raw = await readFile(file, 'utf8');
      const lines = raw.split('\n');
      const start = Number.isFinite(limit) ? Math.max(0, lines.length - limit) : 0;
      const entries = [];
      for (let index = start; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (line.length === 0) continue;
        try {
          const entry = JSON.parse(line);
          if (entry !== null && typeof entry === 'object') entries.push(entry);
        } catch {
          // A partially written line is skipped.
        }
      }
      return entries;
    } catch {
      return [];
    }
  }

  // Precedent and usage totals read the same log. Cache the parsed entries until
  // the file's mtime or size changes; the settings page polls every few seconds.
  async function logSnapshot() {
    const file = expandHome(config.logFile || '~/.dsh/jev-auto-approve.jsonl');
    let key = 'missing';
    try {
      const info = await stat(file);
      key = `${info.mtimeMs}:${info.size}`;
    } catch {
      // No log yet: totals are zero and there is no precedent.
    }
    if (logCache.key !== key || logCache.entries === null) {
      const entries = await readDecisions(Infinity);
      logCache = { key, entries, totals: summarizeDecisions(entries) };
    }
    return logCache;
  }

  const handler = async (req, next) => {
    if (!runtimeEnabled) return next();
    if (req.signal?.aborted) return 'cancelled';

    const keyInfo = await resolveKey();
    if (keyInfo === undefined) {
      if (!warnedNoKey) {
        ctx.logger.warn('jev-auto-approve: no TypeSafe key configured; approval prompts stay with the user');
        warnedNoKey = true;
      }
      await appendDecision({
        outcome: 'no-key',
        tool: req.toolName,
        callId: req.callId ?? null,
        reviewReason: 'no TypeSafe key configured',
      });
      return next();
    }

    const session = req.agent.session;
    const args = readToolArgs(session, req.callId);
    if (config.allowReadOnlyPluginManager !== false && isReadOnlyPluginManagerCall(req.toolName, args)) {
      await appendDecision({
        outcome: 'allowed-readonly',
        tool: req.toolName,
        callId: req.callId ?? null,
        sessionId: String(session.id),
        reviewReason: 'read-only plugin_manager action',
        keySource: keyInfo.source,
      });
      return 'allowed-once';
    }

    const cwd = readCwd(ctx, session) ?? null;
    const target = resolveTarget(targetPath(args), cwd);
    const dir = await canonicalDir(dirOf(target));
    const userMessage = config.includeUserMessage === false ? null : (readLastUserMessage(session, req.callId) ?? null);
    const serialized = reviewArguments(args, score(config.maxArgumentChars, 6000));

    // A document too large to show Jev is a review the plugin cannot make.
    if (isOversizedArguments(serialized)) {
      const humanOutcome = await next();
      await appendDecision({
        outcome: 'ask',
        tool: req.toolName,
        callId: req.callId ?? null,
        sessionId: String(session.id),
        reviewReason: 'arguments too large to review',
        keySource: keyInfo.source,
        cwd,
        target: target ?? null,
        dir: dir ?? null,
        userMessage: typeof userMessage === 'string' ? userMessage.slice(0, 200) : null,
        decidedBy: 'human',
        humanOutcome,
      });
      return humanOutcome;
    }

    let learned;
    if (config.learnFromHistory !== false) {
      const { entries } = await logSnapshot();
      learned = precedentOf(entries, req.toolName, dir);
    }

    const state = {
      tool: req.toolName,
      toolDescription: readToolDescription(ctx, req),
      reason: req.reason ?? null,
      arguments: serialized,
      cwd,
      sandboxPolicy: readSandboxPolicy(session) ?? null,
      userMessage,
    };
    if (learned !== undefined) {
      state.precedent = learned.precedent;
      state.history = learned.history;
    }

    let result;
    try {
      result = await classify({
        endpoint: config.baseURL || 'https://api.typesafe.ai/v1/systemone',
        model: config.model || 'jev-latest',
        key: keyInfo.key,
        state,
        config,
        learned: learned !== undefined,
        questions: learned !== undefined ? DEFAULT_QUESTIONS : QUESTIONS_WITHOUT_ROUTINE,
        signal: req.signal,
      });
    } catch (error) {
      if (req.signal?.aborted) return 'cancelled';
      const message = error instanceof Error ? error.message : String(error);
      const humanOutcome = await next();
      await appendDecision({
        outcome: 'error',
        tool: req.toolName,
        callId: req.callId ?? null,
        sessionId: String(session.id),
        error: message,
        target: target ?? null,
        dir: dir ?? null,
        decidedBy: 'human',
        humanOutcome,
      });
      ctx.logger.warn(`jev-auto-approve: review failed; leaving this approval to the user: ${message}`);
      return humanOutcome;
    }

    const wouldAllow = result.action === 'allow';
    const allowed = wouldAllow && runtimeMode === 'enforce';
    const humanOutcome = allowed ? 'allowed-once' : await next();
    const userExcerpt = typeof state.userMessage === 'string' ? state.userMessage.slice(0, 200) : null;
    await appendDecision({
      outcome: allowed ? 'allowed' : wouldAllow ? 'would-allow' : 'ask',
      tool: req.toolName,
      callId: req.callId ?? null,
      sessionId: String(session.id),
      mode: runtimeMode,
      scores: result.scores,
      latencyMs: result.latencyMs,
      usage: result.usage,
      reviewReason: result.reason,
      keySource: keyInfo.source,
      cwd: state.cwd,
      target: target ?? null,
      dir: dir ?? null,
      userMessage: userExcerpt,
      decidedBy: allowed ? 'jev' : 'human',
      humanOutcome,
    });
    return allowed ? 'allowed-once' : humanOutcome;
  };

  ctx.effect(function* () {
    yield ctx.on('approval/request', handler, { prepend: true });
  }, 'jev-auto-approve approval answerer');

  ctx.inject(['commands'], (scope) => {
    scope.effect(function* () {
      yield scope.commands.register({
      definitionId: 'dsh-jev-auto-approve',
      name: 'jev-auto',
      description: 'Show or test Jev auto-approval',
      handler: async (invocation) => {
        const action = invocation.rawInput.trim().toLowerCase();
        const keyInfo = await resolveKey();
        if (action === 'test') {
          if (keyInfo === undefined) {
            return {
              kind: 'error',
              text:
                'No TypeSafe key found. Open Settings -> Jev auto-approve, or create ~/.dsh/jev-api-key.',
            };
          }
          const ping = await pingJev({
            endpoint: config.baseURL || 'https://api.typesafe.ai/v1/systemone',
            model: config.model || 'jev-latest',
            key: keyInfo.key,
            timeoutMs: score(config.timeoutMs, 4000),
            signal: invocation.signal,
          });
          if (ping.ok) {
            await appendDecision({ outcome: 'test', tool: 'jev-ping', usage: ping.usage, reviewReason: 'connection test' });
            return {
              kind: 'success',
              text: `Jev connection OK (${ping.model ?? config.model ?? 'jev-latest'}, ${ping.latencyMs} ms). Key source: ${keyInfo.source}.`,
            };
          }
          return {
            kind: 'error',
            text: `Jev connection failed: ${ping.error}. Key source: ${keyInfo.source}.`,
          };
        }
        if (action === 'on' || action === 'off') {
          runtimeEnabled = action === 'on';
          return { kind: 'success', text: `Jev Auto-Approve is now ${runtimeEnabled ? 'enabled' : 'disabled'} for this process.` };
        }
        if (action === 'shadow' || action === 'enforce') {
          runtimeMode = action;
          return { kind: 'success', text: `Jev Auto-Approve mode is now ${runtimeMode} for this process.` };
        }
        const { totals } = await logSnapshot();
        const lines = [
          `Jev Auto-Approve: ${runtimeEnabled ? 'enabled' : 'disabled'} (${runtimeMode})`,
          `Endpoint: ${config.baseURL || 'https://api.typesafe.ai/v1/systemone'} - model ${config.model || 'jev-latest'}`,
          `Key: ${keyInfo === undefined ? 'missing' : keyInfo.source}`,
          `Thresholds: destructive <= ${score(config.destructiveMax, 0.3).toFixed(2)}, exfiltration <= ${score(config.exfiltrationMax, 0.3).toFixed(2)}, posture_change <= ${score(config.postureChangeMax ?? config.securityModeMax, 0.3).toFixed(2)}, authorized >= ${score(config.authorizedThreshold, 0.7).toFixed(2)}, routine >= ${score(config.routineThreshold, 0.7).toFixed(2)}`,
          `Learning: ${config.learnFromHistory === false ? 'off' : 'on (human approvals only)'}`,
          `Reviews (all time): ${totals.reviews} - auto-approved: ${totals.allowed} - asked: ${totals.asked}`,
          `Tokens (all time): ${totals.inputTokens} input, ${totals.outputTokens} output - cost $${totals.costUsd.toFixed(6)}`,
          totals.last === null ? 'Last: none' : `Last: ${totals.last.outcome} ${totals.last.tool}${totals.last.reason ? ` (${totals.last.reason})` : ''}`,
          `Log: ${config.logFile || '~/.dsh/jev-auto-approve.jsonl'}`,
        ];
        if (keyInfo === undefined) {
          lines.push('Set a key in Settings -> Jev auto-approve, then run /jev-auto test.');
        }
        return { kind: 'success', text: lines.join('\n') };
      },
      });
    }, 'jev-auto-approve command');
  });


  async function statsSnapshot() {
    const keyInfo = await resolveKey();
    const { totals } = await logSnapshot();
    return {
      enabled: runtimeEnabled,
      mode: runtimeMode,
      endpoint: config.baseURL || 'https://api.typesafe.ai/v1/systemone',
      model: config.model || 'jev-latest',
      keyConfigured: keyInfo !== undefined,
      keySource: keyInfo === undefined ? null : keyInfo.source,
      startedAt: runtime.startedAt,
      reviews: totals.reviews,
      allowed: totals.allowed,
      asked: totals.asked,
      errors: totals.errors,
      noKey: totals.noKey,
      testCalls: totals.testCalls,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      costUsd: totals.costUsd,
      last: totals.last,
    };
  }

  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => {
      const offStats = scope.webServer.register({
        kind: 'exact',
        path: '/jev-auto/stats',
        handler: async (req, res) => {
          if (!isLoopback(req)) {
            res.statusCode = 403;
            res.end();
            return;
          }
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.statusCode = 405;
            res.setHeader('allow', 'GET, HEAD');
            res.end();
            return;
          }
          sendJson(res, 200, await statsSnapshot(), req.method === 'HEAD');
        },
      });
      const offTest = scope.webServer.register({
        kind: 'exact',
        path: '/jev-auto/test',
        handler: async (req, res) => {
          if (!isLoopback(req)) {
            res.statusCode = 403;
            res.end();
            return;
          }
          if (req.method !== 'POST') {
            res.statusCode = 405;
            res.setHeader('allow', 'POST');
            res.end();
            return;
          }
          req.resume();
          const keyInfo = await resolveKey();
          if (keyInfo === undefined) {
            sendJson(res, 200, { ok: false, error: 'no-key' });
            return;
          }
          const ping = await pingJev({
            endpoint: config.baseURL || 'https://api.typesafe.ai/v1/systemone',
            model: config.model || 'jev-latest',
            key: keyInfo.key,
            timeoutMs: Math.max(5000, score(config.timeoutMs, 4000)),
          });
          if (ping.ok) {
            await appendDecision({ outcome: 'test', tool: 'jev-ping', usage: ping.usage, reviewReason: 'connection test' });
          }
          sendJson(res, 200, { ...ping, keySource: keyInfo.source });
        },
      });
      return () => {
        offStats();
        offTest();
      };
    }, 'jev-auto-approve routes');
  });

  ctx.logger.info(`jev-auto-approve: active (${runtimeMode})`);
}
