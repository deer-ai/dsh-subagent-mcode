/**
 * Profile-named MiniMax Code one-shot subagent provider. Every accepted run
 * starts a fresh `mcode acp` (ACP v1 over stdio) in the delegating Session's
 * workspace and publishes only after initialization, session creation and
 * configuration succeed.
 *
 * @module @deer-ai/dsh-subagent-mcode
 */

import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import {
  assertPositiveFinite,
  NO_START_CAPABILITIES,
  assertUsableCwd,
} from '@deepseek-ai/dsh-subagent'
import {
  DEFAULT_DISPOSE_GRACE_MS,
  defaultMcodeLaunch,
  mcodeStartupFailure,
  resolveMcodeLaunch,
  startMcodeRun,
} from './run.js'
import {
  DEFAULT_MCODE_PERMISSION_MODE,
  MCODE_PERMISSION_MODES,
} from './wire.js'

export const name = 'subagent-mcode'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'mcode'

/** Deployment-owned command, model, permission, environment, and release settings. */
export const Config = z.object({
  /** Provider name on `ctx.subagents` (default `mcode`). */
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  /**
   * Absolute path to the native mcode executable or to its JavaScript `cli.js`
   * entry. Omitted resolves this machine's release-layout install
   * (`~/.minimax-code/current` → `releases/<ver>/node_modules/@minimax-ai/code/cli.js`),
   * run with the pinned Volta/Node runtime.
   */
  command: z.string().min(1),
  /** Node executable used when `command` points at a JavaScript entry; defaults to the install's Volta Node. */
  node: z.string().min(1),
  /** MiniMax Code model fixed for this instance (`provider/model`, as advertised by the account). Omitted keeps mcode's own default. */
  model: z.string().min(1),
  /** Thinking effort for the selected model (`low`/`medium`/`high`/`xhigh`/`max`/`default`). Omitted keeps the model default. */
  effort: z.string().min(1),
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env: z.dict(z.string()).default({}),
  /** Unattended permission posture fixed for this Provider instance. */
  permissionMode: z.union([...MCODE_PERMISSION_MODES])
    .default(DEFAULT_MCODE_PERMISSION_MODE),
  /** Grace in milliseconds between subprocess termination tiers. */
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
})

/**
 * @typedef {{
 *   providerName: string,
 *   command: {prefixArgs: string[], entry: string},
 *   model?: string,
 *   effort?: string,
 *   env: Record<string, string>,
 *   permissionMode: string,
 *   disposeGraceMs: number
 * }} ResolvedConfig
 */

/**
 * One registered MiniMax Code transport: a fresh `mcode acp` per run.
 */
class McodeProvider {
  /**
   * @param {string} name
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {ResolvedConfig} config
   */
  constructor(name, ctx, config) {
    this.name = name
    this.ctx = ctx
    this.config = config
    this.capabilities = NO_START_CAPABILITIES
    this.inheritsParentContext = false
  }

  /**
   * @param {import('@deepseek-ai/dsh-subagent').ResolvedSubagentStartRequest} request
   */
  start(request) {
    let cwd
    try {
      cwd = assertUsableCwd('subagent-mcode', 'child cwd', request.cwd)
    } catch (error) {
      if (request.signal.aborted) {
        throw new Error('subagent-mcode: request was aborted before ACP server startup')
      }
      throw mcodeStartupFailure(error)
    }
    const spec = {
      cwd,
      command: this.config.command,
      ...(this.config.model === undefined ? {} : { model: this.config.model }),
      ...(this.config.effort === undefined ? {} : { effort: this.config.effort }),
      permissionMode: this.config.permissionMode,
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: (spawnSpec) => this.ctx.subprocess.spawn(spawnSpec),
      onError: (error, stopReason) => {
        this.ctx.logger.warn(
          `subagent-mcode "${this.name}": child run failed (${stopReason}): ${error.message}`,
        )
      },
    }
    return startMcodeRun(request, spec)
  }
}

/**
 * Register one Profile-named MiniMax Code provider.
 * @param {import('@deepseek-ai/cordis').Context} ctx - context carrying shared
 *   subagent and subprocess services.
 * @param {object} config - registry name, optional model/effort, permission
 *   mode, child environment, and disposal grace.
 */
export function apply(ctx, config) {
  const defaults = defaultMcodeLaunch()
  let command
  if (typeof config.command === 'string' && config.command.length > 0) {
    const node = typeof config.node === 'string' && config.node.length > 0
      ? config.node
      : undefined
    command = resolveMcodeLaunch(config.command, node)
  } else {
    command = defaults
  }
  const resolved = {
    providerName: config.providerName,
    command,
    ...(typeof config.model === 'string' && config.model.length > 0 ? { model: config.model } : {}),
    ...(typeof config.effort === 'string' && config.effort.length > 0 ? { effort: config.effort } : {}),
    env: config.env,
    permissionMode: config.permissionMode,
    disposeGraceMs: config.disposeGraceMs,
  }
  assertPositiveFinite('subagent-mcode', 'disposeGraceMs', resolved.disposeGraceMs)
  if (resolved.disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(
      `subagent-mcode: disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  ctx.subagents.registerProvider(new McodeProvider(
    resolved.providerName,
    ctx,
    resolved,
  ))
}
