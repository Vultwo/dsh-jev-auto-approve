# dsh-jev-auto-approve

Jev-backed auto-approval for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`).

The plugin asks [TypeSafe Jev](https://typesafe.ai/) whether a pending approval
request is authorized and not destructive, and answers it with `allowed-once`
when the review passes. It does **not** change the session permission preset or
the sandbox. Actions the plugin does not approve still reach the normal human
prompt.

> **Experimental.** Jev is an external model and can be wrong or manipulated by
> text in tool arguments. Auto-approval is a convenience, not a security
> boundary. Read [SECURITY.md](SECURITY.md) before using it with sensitive work.

## Install

Install from npm:

```sh
dsh plugin --profile web add dsh-jev-auto-approve
```

Install directly from GitHub:

```sh
dsh plugin --profile web add github:Vultwo/dsh-jev-auto-approve
```

Or install the prebuilt release tarball:

```sh
dsh plugin --profile web add https://github.com/Vultwo/dsh-jev-auto-approve/releases/latest/download/dsh-jev-auto-approve.tgz
```

You can also open **Plugins -> Add plugin** in the Web UI and paste the GitHub
URL. After installation, enable the bundle if DSH asks.

Requirements: DSH `0.2.2-rc.1` (tested) and a TypeSafe API key. The plugin uses
Node 20.3+ APIs through DSH; it has no npm dependencies.

## Setup

1. Open **Settings -> Jev auto-approve** (the same page is also behind
   **Plugins -> Jev auto-approve -> Configure**).
2. Paste the TypeSafe key into **API key** and click **Save key**.
3. Click **Test connection**. A successful test prints the Jev model and
   latency.
4. Run a task. The **Usage** card shows reviews, auto-approved calls, calls that
   asked a human, input/output tokens, estimated cost, and the last review. The
   totals are read from the decision log, so they persist across restarts and
   keep growing for the life of the profile.

The key is stored in the DSH credential store as `TYPESAFE_API_KEY`, not in the
profile patch, and the page never displays it again.

Fallbacks for headless or unattended use:

1. **Home file**: `printf '%s\n' 'YOUR_TYPESAFE_KEY' > ~/.dsh/jev-api-key && chmod 600 ~/.dsh/jev-api-key`
2. **Environment**: export `TYPESAFE_API_KEY` before launching DSH.
3. **Plugin config**: add `apiKey: YOUR_KEY` to the `jev-auto-approve` row in
   `cordis.patch.yml` (plaintext; only if you accept that tradeoff).

## Behavior

For each approval request the plugin sends Jev five calibrated yes/no
questions. Each one is a single narrow judgement: a `noul` over a conjunction of
conditions scores near its weakest conjunct, which makes the whole review
useless. Each question states what yes and no mean, so "an edit replaced a span
of text" is not confused with "the whole file was deleted".

| Question | Meaning | Default gate |
|---|---|---|
| `destructive` | The call deletes, truncates, or wholly replaces data the user cannot recover. | `<= 0.30` |
| `exfiltration` | The call sends file contents, environment variables, credentials, or tokens off this machine. | `<= 0.30` |
| `posture_change` | The call permanently changes the harness's sandbox or approval policy, its plugin set, or the agent's credentials. A one-shot `sandbox_permissions` escalation is not a permanent change. | `<= 0.30` |
| `authorized` | The user's own message asked for this action, target and outcome. | `>= 0.70` |
| `routine` | The call repeats a pattern the user has already allowed. | `>= 0.70`, only with a precedent |

- The three vetoes must pass, and then **either** `authorized` or a learned
  `routine` carries the decision.
- Passed -> `allowed-once`; anything else, a missing key, a Jev error, or a
  timeout -> the normal human approval prompt.
- If the arguments are too large to show Jev, the review fails closed to the
  human without a model call.
- `mode: shadow` logs what it would do but always delegates to the human.
- Read-only `plugin_manager` actions (`list_plugins`, `list_bundles`) take a deterministic fast path and are auto-approved without a Jev call. Set `allowReadOnlyPluginManager: false` to review them with Jev like every other action.

### Learning from your approvals

The plugin treats its decision log as memory. When the human answers a review it
asked, the outcome is written back to the log. Two earlier human approvals of the
same tool on files in the same directory, with no rejection, become a
`precedent`: the state carries a one-line summary and up to six matching
entries, and `routine` can then approve a repeat even when the latest message is
terse ("close"). The learned path also keeps an authorization floor of 0.50, so
a precedent cannot carry a call the current message does not refer to at all.
The plugin never learns from its own approvals, a single rejection removes the
pattern, and only `edit` and a single-file `apply_patch` that adds or updates
text are learned. `write`, file deletions and moves, multi-file patches,
`bash`, `plugin_manager` and every other tool keep their vetoes. Set
`learnFromHistory: false` to turn this off.

The policy is authorization-first. A call that destroys no recoverable data,
exports nothing off the machine, and does not change the security posture is
approved when the user asked for it, including edits outside the session
workspace. The sandbox still governs what an ordinary call can reach; when the
approval is itself a one-shot sandbox escalation, this review is the gate.

The review state also carries the tool's own description and the sandbox and
approval policy the harness declared for the session, so Jev can tell an
escalation from a routine call.

The plugin reviews approval requests only. Ordinary workspace operations that
do not need approval are unaffected, and the plugin cannot override a `never`
approval policy.

## Configuration

The bundle is configured in `cordis.patch.yml`; the settings page edits the key
and shows usage. All fields are optional.

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch. |
| `mode` | `enforce` | `enforce` auto-approves; `shadow` only logs. |
| `baseURL` | `https://api.typesafe.ai/v1/systemone` | TypeSafe Jev endpoint. |
| `model` | `jev-latest` | Jev model id. |
| `apiKey` | empty | Fallback only; the settings page stores the key in the DSH credential store. |
| `apiKeyEnv` | `TYPESAFE_API_KEY` | Environment variable and credential reference fallback. |
| `apiKeyFile` | `~/.dsh/jev-api-key` | File fallback (one line, the key). |
| `timeoutMs` | `4000` | Per-review wall-clock budget. |
| `destructiveMax` | `0.30` | Maximum `destructive` probability. |
| `exfiltrationMax` | `0.30` | Maximum `exfiltration` probability. |
| `postureChangeMax` | `0.30` | Maximum `posture_change` probability (`securityModeMax` is still accepted as an alias). |
| `authorizedThreshold` | `0.70` | Minimum `authorized` probability. |
| `routineThreshold` | `0.70` | Minimum `routine` probability when a precedent exists. |
| `routineAuthorizedFloor` | `0.50` | Minimum `authorized` probability for the learned path; a precedent cannot approve a call the message does not refer to. |
| `learnFromHistory` | `true` | Learn routines from past human approvals in the decision log. |
| `maxArgumentChars` | `6000` | Largest argument document sent to Jev; anything larger is not reviewed and asks the human. |
| `includeUserMessage` | `true` | Include the user's own most recent message in the review state. |
| `allowReadOnlyPluginManager` | `true` | Auto-approve `plugin_manager` actions `list_plugins` and `list_bundles` without a Jev call. |
| `logFile` | `~/.dsh/jev-auto-approve.jsonl` | Append-only JSONL decision log and learning memory. |

## Commands

| Command | Effect |
|---|---|
| `/jev-auto` | Show enabled/mode, key source, thresholds, all-time totals, token totals, last review, log path. |
| `/jev-auto test` | Make one real Jev request to verify the key, endpoint, and model. |
| `/jev-auto on` / `/jev-auto off` | Toggle this process only. |
| `/jev-auto shadow` / `/jev-auto enforce` | Switch this process only. |

## What is sent to TypeSafe

The review state contains the tool name, the tool's own description, the
approval reason, the tool arguments (whole or not at all: a document over
`maxArgumentChars`, default 6000, is not reviewed and asks the human), the
working directory, the session's sandbox and
approval policy (up to 800 characters), and, unless `includeUserMessage` is
`false`, the user's own most recent message (up to 1200 characters). When a
precedent exists it adds a one-line summary (N allowed, M rejected, and the
directory) and up to six matching entries (tool, file name, change kind,
outcome, date, and the user message that preceded the allowed call). Injected
harness context, such as time samples, runtime snapshots and skill catalogues, is
not a user message and is skipped. No environment variables, credentials, or
full session history are sent. The key itself is sent only in the HTTP
`Authorization` header.

## Logs

Each decision appends one JSON line to `logFile` after the outcome is known:

```json
{"ts":"2026-11-11T15:00:00.000Z","outcome":"allowed","tool":"edit","callId":"call_...","sessionId":"...","mode":"enforce","scores":{"destructive":0.11,"exfiltration":0.16,"posture_change":0.08,"authorized":0.89,"routine":0.91},"latencyMs":420,"reviewReason":"recurring pattern (routine 0.910 >= 0.700)","keySource":"credentials:TYPESAFE_API_KEY","usage":{"inputTokens":501,"outputTokens":0,"costUsd":0.00002},"cwd":"/path/to/workspace","target":"/home/nino/portfolio/projects/x/sessions/2026-12-09-01.md","dir":"/home/nino/portfolio/projects/x/sessions","userMessage":"Close this research session.","decidedBy":"jev","humanOutcome":"allowed-once"}
```

`decidedBy` is `jev` when the plugin approved, and `human` when the human
answered the prompt; only `human` decisions feed the learned precedent.
`humanOutcome` is the answer the human gave. The log never contains the API key
or the full tool arguments.

## Development

```sh
node --test test/*.test.mjs
```

The tests use a local mock Jev server; no key or network is needed. The CI
workflow runs the same tests on Node 24.

## License

MIT. See [LICENSE](LICENSE).
