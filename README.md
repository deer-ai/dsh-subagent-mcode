---
description: "The one-shot MiniMax Code subagent provider for users and maintainers choosing a delegation backend, installing a Profile bundle, or configuring an unattended MiniMax Code delegation."
kind: "package-bundle"
---

# @deer-ai/dsh-subagent-mcode

English | [中文](README.zh.md)

## Summary

Install `@deer-ai/dsh-subagent-mcode` into a Profile when delegated work should run in a genuine, unattended MiniMax Code session in the parent Session's workspace. Each delegation spawns a fresh `mcode acp` (ACP v1 over stdio) for one self-contained text task and returns only the selected answer or a safe failure diagnostic. The locally signed-in `mcode` CLI stays authoritative for authentication, so this provider creates no DSH credential, while `permissionMode` chooses the non-interactive approval behaviour. The bundle registers the provider, adds its delegation tool as a global tool, and adds a Settings surface that reads the account's model list and stores the default model and reasoning level for the row.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known limitations and deferred work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Enable **MiniMax Code Subagent** in the Web or Desktop Plugins page when a task should be delegated to the model behind the local MiniMax Code CLI login.

### Prerequisites

The local `mcode` CLI must be installed and signed in (verified against 0.8.5). The release-layout install lives under `%USERPROFILE%\.minimax-code\<ver>\node_modules\@minimax-ai\code\cli.js` with a `current` pointer file selecting the version. The provider resolves that package `cli.js` directly and runs it with the installer's pinned Volta Node (`C:\Program Files\Volta\node.exe`), bypassing the `.cmd` / `.ps1` launcher shims that need a shell. Use `command` with an absolute path to override it.

### Install the bundle

Enabling the bundle installs the package through the normal bundle installer and selects its profile layer. That layer registers the `mcode` provider, adds `subagent_mcode` as a global tool to every Agent, and mounts the Settings service behind the bundle's detail page; no child process starts before a delegation or a probe occurs. Restart only when the installer says a restart is needed.

Disabling deselects the layer and keeps the installed package. Enabling or disabling registers or removes the global tool in the running Host, so live Agents see the change on their next request.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `providerName` | `mcode` | Non-empty registry name on `ctx.subagents`; each mounted instance needs a unique value |
| `command` | `cli.js` behind this machine's `current` pointer | Absolute path to a native mcode executable or to the package `cli.js`. Shell shims such as `.cmd`/`.ps1` are rejected |
| `node` | the installer's Volta Node | Node executable used when `command` points at a JavaScript entry |
| `model` | MiniMax Code's own default | Optional model fixed for every run of this provider instance, e.g. `minimax/MiniMax-M3.1-Flash`; validated against the account model directory |
| `effort` | the model's default | Optional reasoning effort (`low` / `medium` / `high` / `xhigh` / `max` / `default`), validated against the selected model |
| `permissionMode` | `bypass_permissions` | Unattended permission posture fixed for every run of this provider instance |
| `env` | `{}` | Explicit child environment layered over the credential-scrubbed parent environment |
| `disposeGraceMs` | `3000` | Grace between subprocess termination tiers of the shared managed range |

| `permissionMode` value | Native mcode setting | Behaviour |
|---|---|---|
| `bypass_permissions` | `bypassPermissions` (Full access) | Session is configured for full access, and any permission request is answered with "allow once" |
| `auto-approve` | `auto` (Auto) | Lets mcode handle permissions automatically; if a permission request still arrives, selects "allow once" |
| `deny` | `default` (Ask) | Denies every server permission request, so runs needing permissions are denied |

The configured `model` is checked against the model directory returned by `session/new`; if it is not in the account directory the run fails during startup instead of silently falling back. The configured `effort` is sent through mcode's `thinkingEffort` config option, which mcode validates against the options advertised for the selected model; an unadvertised level fails during startup. The model is applied before the effort.

The bundle's detail page carries the model settings. It probes the account by running one throwaway ACP handshake in a temporary directory, lists the models that session advertises plus each model's reasoning levels, and persists a selection immediately on pick — there is no save button, and a single delegated task can still override both values. When the probe reports `mcode-missing`, the page replaces the selectors with an install guide pointing at the [MiniMax Code CLI](https://www.minimax.io) and a recheck button, so nothing is offered for a CLI that is not there.

### Exposed tool

The bundle inserts the Host row `tool-subagent-mcode`, so `subagent_mcode` is a global tool visible to every preset, including minimal. Later user patches can configure or disable that row by id. To mount the provider, tool, and Settings service without selecting the bundle layer, insert the same rows in `cordis.patch.yml`:

```yaml
- insert:
    - id: subagent-mcode
      name: '@deer-ai/dsh-subagent-mcode'
    - id: tool-subagent-mcode
      name: '@deepseek-ai/dsh-tool-subagent'
      config:
        provider: mcode
        toolName: subagent_mcode
        maxDepth: provider-managed
    - id: mcode-settings
      name: '@deer-ai/dsh-subagent-mcode/settings'
```

The tool returns the subagent name when it accepts the task and delivers the result to the parent Agent on completion. Each external activation runs once and accepts no further input or resumption.

### What you get

The completion notification carries the last non-empty assistant message produced by MiniMax Code, or a stop reason plus an optional safe diagnostic. MiniMax Code runs its own agent loop and tools, so its reasoning, tool activity and raw stderr never enter the parent Session; only the final answer is returned. No local child session is created.

### Failure and recovery

Startup failures happen before the run is published and reject the delegation with a fixed diagnostic naming the stage (`initialize`, `session-start`, `configure`, `prompt`, `process` or `teardown`) and a coarse category. Product-level messages that mcode returns in JSON-RPC error responses (for example a model outside the directory, an invalid effort level, or insufficient account balance) are flattened to one line, bounded in length, and appended to the diagnostic; raw protocol text stays on Host stderr. Cancelled runs settle as `aborted`; a turn that completes without a non-empty answer settles as an error.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

This section explains how the provider drives `mcode acp` and where the observable behaviour comes from; the full contract is in [Use this package](#use-this-package).

### Design concept

- **A fresh process and session per run.** Every run starts a new ACP server and opens one session for one prompt; there is no resumption, continuation or pooling.
- **CLI login is authoritative.** The provider creates no credential and adds no API key; it reuses the account already signed in to the local CLI, including that account's model directory.
- **Unattended by default.** Runs start with full access (`bypassPermissions`) and never prompt the user; the optional `deny` posture denies server permission requests. Any other server request fails the run.

### Source map

| File | Role |
|---|---|
| [`lib/index.js`](lib/index.js) | Plugin entry: config schema, command resolution, provider registration |
| [`lib/run.js`](lib/run.js) | Run lifecycle: launch-plan resolution, spawn, publication, settlement, cancellation, disposal |
| [`lib/wire.js`](lib/wire.js) | Minimal ACP v1 JSON-RPC protocol implementation |
| [`lib/probe.js`](lib/probe.js) | Read-only Settings probe: throwaway handshake, model and reasoning-level catalogue |
| [`lib/settings-service.js`](lib/settings-service.js) | Host Remote (`probe` / `save`) that reads and writes the provider row's config |
| [`lib/client.js`](lib/client.js) | Browser half: the bundle detail page's model form and install guide |
| [`cordis.patch.yml`](cordis.patch.yml) | Profile layer registering the provider, the delegation tool, and the Settings service |

### Run flow

Start accepts only a non-empty sequence of text blocks and uses the child working directory selected by the subagent service. It spawns `node <cli.js> acp` there through the subprocess seam, performs the `initialize` handshake, opens a session with `session/new`, and then sets `permissionMode`, `model` and `thinkingEffort` in that order. Only after every one of those steps succeeds is the run published; any earlier failure rejects the delegation with a safe diagnostic.

A published run sends exactly one `session/prompt` and aggregates `agent_message_chunk` updates by `messageId`. The last non-empty assistant message is the answer authority; thought chunks and tool traffic are never selected. Terminal `stopReason` values map to `completed`, `max-tokens`, `refusal`, `aborted` or error (`max_turn_requests` also maps to error with the `limit` category). Cancellation sends `session/cancel` as a notification before terminating the managed process range.

### Protocol facts

Verified against MiniMax Code (mcode) 0.8.5:

- `session/new` returns `models.availableModels` (the account model directory, `modelId` values like `minimax/MiniMax-M3.1-Flash`) and `configOptions` (`permissionMode`, `model`, `thinkingEffort`, `contextWindow`; note `thinkingEffort`, not `effort`).
- `session/set_config_option` takes native `permissionMode` values `default` / `auto` / `bypassPermissions`; an unknown model or effort level is rejected with JSON-RPC `-32602`. It takes `{sessionId, configId, value}` and echoes the session's updated `configOptions`, which the wire adopts, so switching the model reveals that model's effort options.
- `session/prompt` takes the content array under the param name `prompt`. Assistant text streams as `session/update` notifications with `sessionUpdate` `"agent_message_chunk"`; the prompt request resolves with `{ stopReason }`.
- `session/cancel` is a client notification, not a request: sending it as a request is rejected with `-32601 Method not found`. After the notification, the in-flight `session/prompt` resolves with `{ stopReason: "cancelled" }`.
- A server `session/request_permission` uses `optionId` values `allow-once`, optionally `allow-always`, and `deny`. The `auto-approve` / `bypass_permissions` postures only select options whose `kind` is `allow_once` / `allow_always`; the `deny` posture replies `cancelled`.

</details>

-----

<a id="known-limitations-and-deferred-work"></a>
## Known limitations and deferred work

- **Delegation only.** MiniMax Code models cannot be selected as the primary Session model. MiniMax Code runs its own agent loop, so DSH does not see its per-tool steps; only the final answer returns to the parent Session.
- **One model per instance.** The directory binds subagent model selection to DSH's own LLM providers, so an external provider cannot offer per-call model selection. To expose multiple models, mount multiple instances with different `providerName` and tool names.
- **Requires local login.** Delegation fails during startup when the CLI is missing, not signed in, or the configured model is outside the account directory. Runtime errors such as insufficient account balance are returned as an error diagnostic at the prompt stage.
- **Model and effort ids are MiniMax Code's own.** A configured value must be one the account's session advertises; the Settings page is the authoritative list. An unadvertised value fails during configuration rather than falling back.
- **The Settings probe costs a process start.** Reading the model list performs one real ACP handshake in a temporary directory and is bounded to 45 seconds; it never submits a prompt.
- **Actual permission prompts depend on mcode's own policy.** The plugin answers ACP-level requests as described above; in testing on 0.8.5, even with the `default` posture, a file write or delete in the run could be allowed by mcode's own policy without emitting `request_permission`.
- **Not an LLM provider bridge.** Registering these models in the DSH main-model selector would require reversing the upstream WebSocket protocol and credential container; that approach was deliberately ruled out of scope.
