/**
 * Host-facing Settings surface for the MiniMax Code subagent. Registered as its
 * own patch row (a separate service, so the API Gateway's source-mode discovery
 * can see it) it exposes two Remote methods to the browser Settings form:
 *
 * - `probe(signal)`: runs a throwaway ACP handshake to report whether this
 *   machine's mcode can open a session and what models / thinking-effort levels
 *   it advertises, alongside the provider row's currently saved model and
 *   effort. Sign-in is no longer inferred from the handshake; the mcode CLI
 *   surfaces sign-in errors on a real run.
 * - `save(input, signal)`: persists the chosen model / effort into the
 *   provider row's config through the config editor.
 *
 * The provider row itself (`subagent-mcode`) stays untouched; this service
 * only reads and writes its config.
 *
 * @module @deer-ai/dsh-subagent-mcode/settings
 */

import z from '@deepseek-ai/schemastery'
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { probeMcode, resolveProbeLaunch } from './probe.js'

/** Provider row id this service reads and writes. */
const DEFAULT_TARGET_ROW = 'subagent-mcode'

/** Prototype marker key the Gateway's source-mode discovery reads. */
const REMOTE_METHODS_KEY = '@deepseek-ai/dsh-typert-protocol/remote-methods'

/** @param {unknown} value
 * @returns {string|null}
 */
function savedText(value) {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export default class McodeSettingsService extends TypertRemoteService {
  /** Services this row needs at activation. */
  static inject = ['subprocess', 'configEditor']
  /**
   * @typedef {{ targetRowId: string }} SettingsConfig
   */
  static Config = z.object({
    /** The provider row id whose config this service reads and writes. */
    targetRowId: z.string().min(1).default(DEFAULT_TARGET_ROW),
  })

  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {SettingsConfig} config
   */
  constructor(ctx, config) {
    super(ctx, 'mcode')
    this.targetRowId = config.targetRowId
  }

  /**
   * The provider row's written-layer view, or undefined when the row is absent.
   * @returns {{entry: any, inherited: Record<string, unknown>, override: Record<string, unknown>}|undefined}
   */
  targetItem() {
    const items = /** @type {any} */ (this.ctx).configEditor.configuration()
    return items.find(item => item.entry.options.id === this.targetRowId)
  }

  /**
   * @returns {Record<string, unknown>}
   */
  currentConfig() {
    const item = this.targetItem()
    return item === undefined ? {} : { ...item.inherited, ...item.override }
  }

  /**
   * Report the session's model / thinking options and the provider row's
   * saved selections.
   * @param {AbortSignal} signal
   */
  async probe(signal) {
    const config = this.currentConfig()
    const launch = resolveProbeLaunch({
      command: typeof config.command === 'string' ? config.command : undefined,
      node: typeof config.node === 'string' ? config.node : undefined,
    })
    const result = await probeMcode({
      launch,
      spawn: (spec) => /** @type {any} */ (this.ctx).subprocess.spawn(spec),
      signal,
    })
    return {
      ...result,
      configModel: savedText(config.model),
      configEffort: savedText(config.effort),
    }
  }

  /**
   * Persist the chosen model and effort into the provider row. Empty strings
   * clear the value so the provider falls back to mcode's own defaults.
   * @param {{model?: string, effort?: string}} input
   * @param {AbortSignal} signal
   */
  async save(input, signal) {
    signal.throwIfAborted()
    const item = this.targetItem()
    if (item === undefined) {
      throw new RemoteError('mcode/target-row-missing', `the ${this.targetRowId} provider row is not present in this profile`)
    }
    const model = typeof input?.model === 'string' ? input.model : ''
    const effort = typeof input?.effort === 'string' ? input.effort : ''
    await /** @type {any} */ (this.ctx).configEditor.edit(item.entry, (current) => {
      const next = { ...current }
      if (model.length > 0) next.model = model
      else delete next.model
      if (effort.length > 0) next.effort = effort
      else delete next.effort
      return next
    })
    const config = this.currentConfig()
    return { model: savedText(config.model), effort: savedText(config.effort) }
  }
}

// Source-mode Remote descriptors: the Gateway reads these markers off the
// prototype (no generated artifact). Both methods take plain JSON arguments and
// an optional trailing cancellation signal.
Object.defineProperty(McodeSettingsService.prototype, REMOTE_METHODS_KEY, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([
      Object.freeze({ method: 'probe', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'save', invocation: Object.freeze({ kind: 'direct' }) }),
    ]),
  }),
})
