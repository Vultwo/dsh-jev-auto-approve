# Changelog

## 0.5.0

- **Persistent usage analytics.** The Settings card and `/jev-auto` now aggregate
  the decision log instead of in-memory counters, so reviews, auto-approved
  calls, asked-a-human calls, tokens, cost and the last review survive a restart
  and keep growing. The card is labelled **All time**; connection tests are
  logged too, so their tokens are counted.
- **Fix: nothing could ever be auto-approved.** Across 41 production reviews the
  `authorized` score topped out at 0.63 against an 0.80 gate, so no combination
  of the other gates could pass. Every one of those reviews was also a one-shot
  `danger-full-access` escalation, which the old `security_mode` question read as
  a permanent settings change and the old `destructive` question read as an
  overwrite of existing data.
- **Replace the question set with bounded judgements.** `security_mode` becomes
  `posture_change` (permanent settings, plugins or credentials only; a one-shot
  `sandbox_permissions` escalation is explicitly not one), and `destructive`
  now separates "replaced a span of text" from "deleted or wholly replaced the
  data". Both gain `criteria` for yes and no. `exfiltration` and `authorized`
  are reworded to match.
- **Learn from the approvals you give.** The human's answer to every review the
  plugin delegated is written back to the decision log. Two human approvals of
  the same tool on files in the same directory, with no rejection, become a
  `precedent`; the state then carries a short summary and up to six entries, and
  a new `routine` question can approve a repeat. The plugin never learns from
  its own approvals, a rejection removes the pattern, and only `edit` and a
  single-file `apply_patch` that adds or updates text are learned.
- **Reframe the thresholds to Jev's calibrated bands:** vetoes at `<= 0.30`, and
  `authorized` or `routine` at `>= 0.70`. `securityModeMax` is still accepted as
  an alias for `postureChangeMax`.
- **Send the tool's own description** in the state, so Jev reads what `edit` and
  `bash` do instead of guessing from the name.
- **Never show Jev a partial call.** The arguments are sent whole or not at
  all; a document over the cap is not reviewed, so no field is silently
  clipped.
- Log the human outcome, `decidedBy`, target path and directory, which is what
  makes learning possible on the next review.
- **Tighten the learned path:** only `edit` and a single-file `apply_patch` that
  adds or updates text are learned; `write`, deletions, moves and multi-file
  patches are excluded. A `routine` approval now also needs
  `authorized >= 0.50`, so a precedent cannot carry an unrelated call. The
  `routine` question is only sent when a precedent exists.
- **Fail closed when the call is too large to show.** If the arguments exceed
  `maxArgumentChars` (default 6000), the plugin delegates to the human without a
  Jev call.
- Resolve relative tool paths against the session working directory, and read
  the whole decision log for precedent so a rejection cannot age out of the
  scan window.

## 0.4.0

- **The key page now lives in Settings.** The client registers a
  `settings.section` entry (id `jev-auto-approve`, order 32, label
  "Jev auto-approve"), so **Settings -> Jev auto-approve** opens the TypeSafe key
  and usage page directly. Previously the page was only reachable through
  **Plugins -> Jev auto-approve -> Configure**, because the client registered
  `plugins.row.config` and no settings section.
- Register `settings.section.icon` for that entry, so the Settings navigation
  row carries the plugin's own artwork instead of the default settings glyph.
- The Plugins row keeps its Configure control; both entry points render the
  same page and share one set of data and actions.
- **New icon.** Replace the checkmark on a blue square with a Jev head (antenna,
  two eyes) and an approved-check badge. The same shapes are drawn inline for
  the Settings navigation glyph.
- Fix the **Save key** button's contrast: its text used a hardcoded white while
  the brand fill is near-white in the dark theme, so the label was invisible.
  It now uses the theme's paired `label-primary-foreground` token, which is
  near-black in the dark theme and white in the light one.

## 0.3.0

- **Fix: the user message was never sent to Jev.** The plugin read
  `event.data.message.content`, but DeepSeek Harness writes user text at
  `event.data.content`. `userMessage` was therefore always `null`, so the
  `authorized` question was answered against a state that contained no
  authorization evidence. Production reviews scored it 0.09 to 0.35 and none
  passed.
- Skip injected harness context when reading the message. Time samples, runtime
  snapshots and skill catalogues arrive as `user/message` events too; only
  `data.source.kind === "user"` came from the person typing. The scan also stops
  at the pending `tool/call`, so a later message cannot retroactively authorize
  it.
- Add `sandboxPolicy` to the review state: the `sandbox:policy` and
  `approval:policy` sections of the harness runtime-context snapshot, so Jev can
  tell an escalation from a routine call.
- **Replace the question set.** `safe` asked a single `noul` over six conjoined
  conditions, which scores near its weakest conjunct: it averaged 0.24 against a
  0.85 gate and blocked every review, including plain reads. It is replaced by
  `destructive`, `exfiltration` and `security_mode`, each one narrow judgement,
  alongside the unchanged `authorized`.
- **Policy change.** Authorization now carries the decision, guarded by three
  vetoes. A call is approved when it destroys no pre-existing data, exports
  nothing off the machine, keeps the security posture, and the user asked for it.
  This reverses the previous stance, where anything outside the session
  workspace reached a human regardless of authorization.
- Rename the threshold settings: `safeThreshold` and `irreversibleMax` are gone,
  replaced by `destructiveMax`, `exfiltrationMax` and `securityModeMax`. A
  profile that still sets the old keys falls back to the defaults.
- Test the session reader against real event shapes, including the regression
  case for the bug, and assert that the review state carries both the user
  message and the sandbox policy.

## 0.2.5

- Auto-approve read-only `plugin_manager` actions `list_plugins` and `list_bundles` without a Jev call; configurable with `allowReadOnlyPluginManager`.

## 0.2.4

- First npm release through staged publishing; no plugin behavior changes.
- Document the npm install command.

## 0.2.3

- Fix cold-start route registration by waiting for the `webServer` and
  `commands` services with `ctx.inject`.
- Use the TypeSafe `/v1/systemone` endpoint.
- Add the English settings page for the TypeSafe key and usage stats.
- Record input/output tokens and estimated cost from Jev responses.
- Add 16 unit and integration tests that run without a key or network.

## 0.1.0

- Initial approval-review plugin: three calibrated Jev questions, human
  fallback on any failure, credential-store key, `/jev-auto` command.
