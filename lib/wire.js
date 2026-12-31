/**
 * Minimal ACP v1 protocol adapter for `mcode acp`. The shared
 * JsonRpcLineTransport owns framing and request correlation; this module owns
 * the ACP method calls, the one session/prompt per run, unattended
 * permission responses, and terminal-answer selection.
 *
 * Wire facts verified against MiniMax Code (mcode) 0.8.5:
 * - `initialize` negotiates protocolVersion 1 and advertises no client
 *   capabilities (no fs/terminal/elicitation).
 * - `session/new` returns `sessionId`, `models.availableModels` (the account's
 *   model directory, ids like `minimax/MiniMax-M3.1-Flash`) and
 *   `configOptions` with ids `permissionMode`, `model`, `thinkingEffort`
 *   (not `effort`), and `contextWindow`.
 * - `session/set_config_option` accepts `permissionMode` values
 *   `default` | `auto` | `bypassPermissions`; an unknown model or effort
 *   fails with JSON-RPC -32602 (`Invalid params`).
 * - `session/prompt` takes the content array under the param name `prompt`.
 * - Assistant text streams as `session/update` notifications with
 *   sessionUpdate `agent_message_chunk` and a per-message `messageId`;
 *   thoughts stream separately as `agent_thought_chunk`.
 * - `session/cancel` is a client NOTIFICATION (`notify`), not a request: a
 *   JSON-RPC request is rejected with -32601 Method not found. After the
 *   notification the in-flight `session/prompt` resolves with
 *   `{ stopReason: 'cancelled' }`.
 * - A server `session/request_permission` offers options with optionIds
 *   `allow-once`, optionally `allow-always`, and `deny`; the server maps a
 *   `selected` outcome by optionId and treats `cancelled` as deny.
 *
 * @module @deer-ai/dsh-subagent-mcode/wire
 */

import { errorMessage } from '@deepseek-ai/dsh-error'
import { JsonRpcLineTransport, JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol'

/** @type {readonly string[]} Product-level permission postures for unattended runs. */
export const MCODE_PERMISSION_MODES = [
  'bypass_permissions',
  'auto-approve',
  'deny',
]

/** Safe default for unattended runs: request no permission prompts at all. */
export const DEFAULT_MCODE_PERMISSION_MODE = 'bypass_permissions'

/** Native mcode `permissionMode` config value for each provider posture. */
const NATIVE_PERMISSION_MODES = {
  bypass_permissions: 'bypassPermissions',
  'auto-approve': 'auto',
  deny: 'default',
}

const CLIENT_NAME = 'dsh-subagent-mcode'
const CLIENT_VERSION = '0.2.0'

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function object(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`subagent-mcode: ACP server returned invalid ${label}`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function string(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`subagent-mcode: ACP server returned invalid ${label}`)
  }
  return value
}

/** @param {unknown} value */
function thrown(value) {
  return value instanceof Error ? value : new Error(String(value))
}

/** @param {AbortSignal} signal */
function abortError(signal) {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(`subagent-mcode: ACP request aborted: ${errorMessage(signal.reason)}`)
}

/**
 * @template T
 * @param {Promise<T>} pending
 * @param {AbortSignal} signal
 * @returns {Promise<T>}
 */
async function raceAbort(pending, signal) {
  if (signal.aborted) {
    void pending.catch(() => {})
    throw abortError(signal)
  }
  /** @type {(error: Error) => void} */
  let rejectAbort
  const aborted = new Promise((_, reject) => { rejectAbort = reject })
  const onAbort = () => { rejectAbort(abortError(signal)) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([pending, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * One ACP connection and its single session/prompt.
 *
 * The class deliberately exposes no generic request surface. Supporting
 * another ACP method must first become part of the provider contract.
 */
export class McodeAcpWire {
  /**
   * @param {import('node:stream').Readable} input
   * @param {import('node:stream').Writable} output
   * @param {string} permissionMode one of MCODE_PERMISSION_MODES
   * @param {string} [model]
   * @param {string} [effort]
   */
  constructor(input, output, permissionMode, model, effort) {
    /** @type {import('node:stream').Readable} */
    this.input = input
    /** @type {string} */
    this.permissionMode = permissionMode
    /** @type {string|undefined} */
    this.model = model
    /** @type {string|undefined} */
    this.effort = effort
    /** @type {JsonRpcLineTransport} */
    this.transport = new JsonRpcLineTransport(input, output)
    /** @type {PromiseWithResolvers<never>} */
    this.fatal = Promise.withResolvers()
    void this.fatal.promise.catch(() => {})
    /** @type {string|undefined} */
    this.sessionId = undefined
    /** Ordered assistant message texts keyed by messageId (thoughts excluded). @type {Map<string, string>} */
    this.messages = new Map()
    /** @type {string|undefined} */
    this.diagnostic = undefined
    /** @type {string|undefined} bounded server-authored detail for a JSON-RPC error response. @type {string|undefined} */
    this.detail = undefined
    /** @type {boolean} */
    this.inputEnded = false
    /** @type {boolean} */
    this.terminalObserved = false
    /** @type {boolean} */
    this.closed = false

    this.transport.onRequest((method, params) => this.handleServerRequest(method, params))
    this.transport.onNotification((method, params) => {
      try {
        this.handleNotification(method, params)
      } catch (error) {
        this.fail(thrown(error))
      }
    })
    // Stable bound references so close() can detach exactly what start
    // attached.
    this._onInputError = this.onInputError.bind(this)
    this._onInputEnd = this.onInputEnd.bind(this)
    this._onOutputError = this.onOutputError.bind(this)
    this.input.on('error', this._onInputError)
    this.input.on('end', this._onInputEnd)
    output.on('error', this._onOutputError)
  }

  /** Start reading ACP frames. */
  start() {
    this.transport.start()
  }

  /**
   * Whether protocol output ended before a terminal prompt result.
   * @returns {boolean} `true` only for an early protocol close without a terminal result.
   */
  endedBeforeTerminal() {
    return this.inputEnded && !this.terminalObserved
  }

  /**
   * Perform the ACP initialize handshake.
   * @param {AbortSignal} signal - unpublished-start cancellation.
   */
  async initialize(signal) {
    await this.guarded(this.transport.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
    }, signal), signal)
  }

  /**
   * Open the run's private session and retain its identity. A configured
   * model absent from the account directory fails startup before any
   * configuration request is sent.
   * @param {string} cwd - selected child working directory.
   * @param {AbortSignal} signal - unpublished-start cancellation.
   */
  async startSession(cwd, signal) {
    const response = object(
      await this.guarded(this.transport.request('session/new', { cwd, mcpServers: [] }, signal), signal),
      'session/new response',
    )
    this.sessionId = string(response.sessionId, 'session/new session id')
    this.configOptions = Array.isArray(response.configOptions) ? response.configOptions : []
    if (this.model !== undefined) {
      const available = response.models
      if (available !== null && typeof available === 'object' && !Array.isArray(available)) {
        const models = available.availableModels
        if (Array.isArray(models) && models.length > 0) {
          const known = models.some((entry) =>
            entry !== null && typeof entry === 'object' && entry.modelId === this.model)
          if (!known) {
            throw new Error(
              `subagent-mcode: model "${this.model}" is not in the account's model directory (${models.length} models available)`,
            )
          }
        }
      }
    }
  }

  /**
   * Apply the configured model, thinking effort, and permission posture before
   * the turn. Each is a startup request whose failure rejects the delegation.
   * Model must be set before effort because the advertised effort options
   * depend on the selected model.
   * @param {AbortSignal} signal - unpublished-start cancellation.
   */
  async configure(signal) {
    const sessionId = this.sessionId
    const nativePermissionMode = NATIVE_PERMISSION_MODES[this.permissionMode]
    if (nativePermissionMode === undefined) {
      throw new Error(`subagent-mcode: unsupported permission mode "${this.permissionMode}"`)
    }
    await this.guarded(this.transport.request('session/set_config_option', {
      sessionId,
      configId: 'permissionMode',
      value: nativePermissionMode,
    }, signal), signal)
    if (this.model !== undefined) {
      await this.guarded(this.transport.request('session/set_config_option', {
        sessionId,
        configId: 'model',
        value: this.model,
      }, signal), signal)
    }
    if (this.effort !== undefined) {
      // mcode names its reasoning-effort select `thinkingEffort`; its options
      // are per model (for example low/medium/high/xhigh/max/default) and an
      // unadvertised value is rejected by the server with -32602.
      await this.guarded(this.transport.request('session/set_config_option', {
        sessionId,
        configId: 'thinkingEffort',
        value: this.effort,
      }, signal), signal)
    }
  }

  /**
   * Set one session config option and refresh the cached `configOptions` when
   * the server echoes them back. Used by the settings probe to enumerate the
   * thinking-effort options each model advertises.
   * @param {string} configId
   * @param {unknown} value
   * @param {AbortSignal} signal
   * @returns {Promise<unknown>}
   */
  async setConfigOption(configId, value, signal) {
    const sessionId = this.sessionId
    if (sessionId === undefined) {
      throw new Error('subagent-mcode: no session to set config option on')
    }
    const response = await this.guarded(this.transport.request('session/set_config_option', {
      sessionId,
      configId,
      value,
    }, signal), signal)
    if (response !== null && typeof response === 'object' && Array.isArray(response.configOptions)) {
      this.configOptions = response.configOptions
    }
    return response
  }

  /**
   * Submit the one text-only task and wait for the terminal prompt result.
   * @param {readonly string[]} texts - already validated task text blocks.
   * @param {AbortSignal} signal - local cancellation for the published run.
   * @returns {Promise<{stopReason: string, category?: string}>}
   */
  async runPrompt(texts, signal) {
    const sessionId = this.sessionId
    const response = object(await this.guarded(
      this.transport.request('session/prompt', {
        sessionId,
        prompt: texts.map(text => ({ type: 'text', text })),
      }, signal),
      signal,
    ), 'session/prompt response')
    this.terminalObserved = true
    const stopReason = typeof response.stopReason === 'string' ? response.stopReason : 'unknown'
    switch (stopReason) {
      case 'end_turn':
        return { stopReason: 'completed' }
      case 'max_tokens':
        return { stopReason: 'max-tokens', category: 'limit' }
      case 'max_turn_requests':
        return { stopReason: 'error', category: 'limit' }
      case 'refusal':
        return { stopReason: 'refusal', category: 'product-error' }
      case 'cancelled':
        return { stopReason: 'aborted' }
      default:
        return { stopReason: 'error', category: 'invalid-result' }
    }
  }

  /**
   * Best-effort remote cancellation of the in-flight prompt. mcode implements
   * `session/cancel` as a client notification; sending it as a request would
   * fail with -32601. Local settlement and process teardown remain
   * authoritative when the child no longer accepts protocol messages.
   */
  cancel() {
    if (this.sessionId === undefined || this.closed) return
    try {
      this.transport.notify('session/cancel', { sessionId: this.sessionId })
    } catch (_transportClosed) {
      // Local settlement and teardown own the outcome.
    }
  }

  /**
   * The last non-empty assistant message observed for this prompt, preserving
   * exact bytes. Thoughts never count as the answer.
   * @returns {Array<{type: 'text', text: string}>}
   */
  collectOutput() {
    let selected
    for (const text of this.messages.values()) {
      if (text.trim().length > 0) selected = text
    }
    return selected !== undefined ? [{ type: 'text', text: selected }] : []
  }

  /**
   * The latest safe unattended permission fact observed for this run.
   * @returns {string|undefined}
   */
  collectDiagnostic() {
    return this.diagnostic
  }

  /**
   * A bounded, single-line server-authored message from the latest JSON-RPC
   * error response (for example an invalid model or an account balance error),
   * suitable for a failure diagnostic. Transport and stream errors are not
   * surfaced here.
   * @returns {string|undefined}
   */
  safeDetail() {
    return this.detail
  }

  /** @param {unknown} error */
  observeError(error) {
    if (!(error instanceof JsonRpcResponseError) || typeof error.message !== 'string') return
    // Strip control characters and bound the length so a server message cannot
    // break the diagnostic frame or balloon the tool result.
    const cleaned = error.message.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
    if (cleaned.length === 0) return
    this.detail = cleaned.length > 500 ? `${cleaned.slice(0, 497)}...` : cleaned
  }

  /** Detach JSON-RPC listeners and reject outstanding requests. Idempotent. */
  close() {
    if (this.closed) return
    this.closed = true
    this.input.off('error', this._onInputError)
    this.input.off('end', this._onInputEnd)
    this.transport.close()
  }

  /**
   * @template T
   * @param {Promise<T>} pending
   * @param {AbortSignal} signal
   * @returns {Promise<T>}
   */
  async guarded(pending, signal) {
    const withFatal = Promise.race([this.fatal.promise, pending])
    try {
      return await raceAbort(withFatal, signal)
    } catch (error) {
      this.observeError(error)
      throw error
    }
  }

  /** @param {Error} error */
  fail(error) {
    this.fatal.reject(error)
  }

  /** @param {Error} error */
  onInputError(error) {
    this.fail(error)
  }

  /** @param {Error} error */
  onOutputError(error) {
    this.fail(error)
  }

  onInputEnd() {
    this.inputEnded = true
    this.fail(new Error('subagent-mcode: ACP protocol stream closed'))
  }

  /**
   * @param {'approved'|'denied'} decision
   * @param {string} detail
   */
  recordPermissionDecision(decision, detail) {
    this.diagnostic = `MiniMax Code unattended decision (mode: ${this.permissionMode}; decision: ${decision}): ${detail}`
  }

  /**
   * @param {string} method
   * @param {Record<string, unknown>} params
   * @returns {Promise<unknown>}
   */
  handleServerRequest(method, params) {
    try {
      if (method === 'session/request_permission') {
        if (this.sessionId !== undefined && params.sessionId !== this.sessionId) {
          throw new Error('subagent-mcode: ACP permission request referenced another session')
        }
        if (this.permissionMode === 'deny') {
          this.recordPermissionDecision('denied', 'the provider denies tool permissions in unattended mode')
          return Promise.resolve({ outcome: { outcome: 'cancelled' } })
        }
        const options = params.options
        // Select an allow option by its advertised kind rather than trusting
        // option order; anything that is not an allow option is not granted.
        const allowed = Array.isArray(options)
          ? options.filter((entry) => entry !== null
            && typeof entry === 'object'
            && (entry.kind === 'allow_once' || entry.kind === 'allow_always'))
          : []
        const first = allowed.find(entry => entry.kind === 'allow_once') ?? allowed[0]
        const optionId = first !== undefined && typeof first.optionId === 'string' ? first.optionId : undefined
        if (optionId === undefined) {
          this.recordPermissionDecision('denied', 'the server offered no selectable allow option')
          return Promise.resolve({ outcome: { outcome: 'cancelled' } })
        }
        const name = typeof first.name === 'string' ? first.name : optionId
        this.recordPermissionDecision('approved', `selected "${name}" without an interactive user`)
        return Promise.resolve({ outcome: { outcome: 'selected', optionId } })
      }
      // No fs/terminal/elicitation client capabilities are advertised; any
      // other server request is a protocol violation for this provider.
      throw new Error(`subagent-mcode: unsupported ACP request ${JSON.stringify(method)}`)
    } catch (error) {
      const normalized = thrown(error)
      this.fail(normalized)
      return Promise.reject(normalized)
    }
  }

  /**
   * @param {string} method
   * @param {Record<string, unknown>} params
   */
  handleNotification(method, params) {
    if (method !== 'session/update') return
    if (this.sessionId !== undefined && params.sessionId !== this.sessionId) return
    const update = object(params.update, 'session/update update')
    if (update.sessionUpdate === 'agent_message_chunk') {
      const messageId = string(update.messageId, 'agent_message_chunk message id')
      const content = object(update.content, 'agent_message_chunk content')
      if (content.type !== 'text' || typeof content.text !== 'string') {
        throw new Error('subagent-mcode: ACP server returned an invalid message chunk')
      }
      this.messages.set(messageId, (this.messages.get(messageId) ?? '') + content.text)
      return
    }
    // agent_thought_chunk, tool_call, tool_call_update, plan,
    // config_option_update, current_mode_update, available_commands_update,
    // session_info_update, usage_update: non-answer traffic; the last non-empty
    // assistant message stays the answer authority. Unknown forward-compat
    // variants are tolerated.
  }
}

/** True when a wire rejection is a JSON-RPC error response from mcode. */
export function isJsonRpcResponseError(error) {
  return error instanceof JsonRpcResponseError
}
