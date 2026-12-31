/**
 * One-shot, read-only probe of this machine's MiniMax Code ACP server. It
 * starts a throwaway `mcode acp` in a private temp working directory,
 * performs the `initialize` + `session/new` handshake, and reads the
 * session's `configOptions` (the account's real model list and per-model
 * thinking-effort options). It never submits a prompt and always tears the
 * child down.
 *
 * The probe no longer gates on sign-in: sign-in errors surface on a real run
 * from the Code provider, so the settings page does not need to infer login
 * state from the handshake.
 *
 * @module @deer-ai/dsh-subagent-mcode/probe
 */

import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { errorMessage } from '@deepseek-ai/dsh-error'
import {
  DEFAULT_DISPOSE_GRACE_MS,
  defaultMcodeLaunch,
  resolveMcodeLaunch,
} from './run.js'
import { McodeAcpWire, DEFAULT_MCODE_PERMISSION_MODE } from './wire.js'

/** Upper bound for one probe so a hung server cannot pin a Settings tab open. */
export const PROBE_TIMEOUT_MS = 45_000

/** @typedef {{ value: string, name: string }} ProbeOption */
/** @typedef {{
 *  ok: boolean,
 *  reason?: 'mcode-missing'|'startup-failed'|'session-unavailable',
 *  detail?: string,
 *  models?: ProbeOption[],
 *  efforts?: ProbeOption[],
 *  effortConfigId?: string|null,
 *  modelCurrent?: string|null,
 *  modelEfforts?: Record<string, ProbeOption[]>,
 * }} ProbeResult */
/**
 * `modelEfforts` maps each model value to its thinking-effort options.
 * Effort options vary by model; the map is built by selecting each model
 * through ACP and reading the options its response advertises.
 */

/**
 * Resolve the launch plan the probe uses. Honors a configured `command`/`node`
 * so the probe exercises the same binary the provider runs; otherwise falls
 * back to this machine's default MiniMax Code install.
 * @param {{command?: string, node?: string, env?: NodeJS.ProcessEnv}} inputs
 * @returns {{prefixArgs: string[], entry: string, missing?: string}}
 */
export function resolveProbeLaunch({ command, node, env = process.env } = {}) {
  if (typeof command === 'string' && command.length > 0) {
    return resolveMcodeLaunch(command, node)
  }
  return defaultMcodeLaunch({ env })
}

/** @param {unknown} value
 * @returns {string|undefined}
 */
function text(value) {
  if (value instanceof Error) return value.message
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * The last chunk of a captured stderr buffer, bounded for a detail message.
 * @param {string} stderr
 * @returns {string|undefined}
 */
function stderrTail(stderr) {
  const cleaned = stderr.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim()
  if (cleaned.length === 0) return undefined
  return cleaned.length > 400 ? `${cleaned.slice(-400)}` : cleaned
}

/**
 * @param {Array<Record<string, unknown>>} configOptions
 * @param {string} id
 * @returns {ProbeOption[]}
 */
function selectOptions(configOptions, id) {
  const option = configOptions.find(entry => entry !== null && typeof entry === 'object' && entry.id === id)
  if (option === undefined || !Array.isArray(option.options)) return []
  return option.options
    .filter(entry => entry !== null && typeof entry === 'object' && typeof entry.value === 'string')
    .map(entry => ({ value: /** @type {string} */ (entry.value), name: typeof entry.name === 'string' ? entry.name : /** @type {string} */ (entry.value) }))
}

/**
 * @param {Array<Record<string, unknown>>} configOptions
 * @param {string} id
 * @returns {string|null}
 */
function effortConfigIdFor(configOptions, id) {
  return configOptions.some(o => o !== null && typeof o === 'object' && o.id === id) ? id : null
}

/**
 * @param {Array<Record<string, unknown>>} configOptions
 * @param {string} id
 * @returns {string|null}
 */
function currentValue(configOptions, id) {
  const option = configOptions.find(entry => entry !== null && typeof entry === 'object' && entry.id === id)
  return option !== undefined && typeof option.currentValue === 'string' ? option.currentValue : null
}

/** Remove the probe's private working directory, best effort. */
function cleanupDir(dir) {
  try { rmSync(dir, { recursive: true, force: true }) } catch (_removed) { /* temp dir may already be gone */ }
}

/**
 * Run one probe.
 * @param {{
 *   launch: {prefixArgs: string[], entry: string, missing?: string},
 *   spawn: (spec: any) => any,
 *   signal: AbortSignal,
 *   onError?: (error: Error, stopReason: string) => void,
 * }} spec
 * @returns {Promise<ProbeResult>}
 */
export async function probeMcode(spec) {
  const { launch, spawn, signal } = spec
  const entry = launch.entry
  // Resolution already decided whether mcode is installed: a `missing`
  // reason means no mcode CLI reaches an ACP entry. Report that instead of
  // probing a stale path left behind by an uninstall.
  if (typeof launch.missing === 'string' && launch.missing.length > 0) {
    return { ok: false, reason: 'mcode-missing', detail: launch.missing }
  }
  if (!existsSync(entry)) {
    return { ok: false, reason: 'mcode-missing', detail: `mcode ACP entry not found at ${entry}` }
  }
  for (const binary of launch.prefixArgs) {
    if (!existsSync(binary)) {
      return { ok: false, reason: 'mcode-missing', detail: `mcode runtime not found at ${binary}` }
    }
  }

  const cwd = mkdtempSync(join(tmpdir(), 'dsh-mcode-probe-'))
  /** @type {any} */
  let child
  try {
    child = spawn({
      argv: [...launch.prefixArgs, entry, 'acp'],
      cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: DEFAULT_DISPOSE_GRACE_MS,
      env: {},
    })
  } catch (error) {
    cleanupDir(cwd)
    return { ok: false, reason: 'startup-failed', detail: text(error) ?? 'failed to start the mcode ACP server' }
  }

  const wire = new McodeAcpWire(child.stdout, child.stdin, DEFAULT_MCODE_PERMISSION_MODE, undefined, undefined)
  const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
  let stderr = ''
  const onStderr = (chunk) => { stderr += typeof chunk === 'string' ? chunk : chunk.toString() }
  child.stderr?.on('data', onStderr)
  let initializeOk = false
  try {
    wire.start()
    await wire.initialize(probeSignal)
    initializeOk = true
    await wire.startSession(cwd, probeSignal)
    const configOptions = wire.configOptions || []
    const models = selectOptions(configOptions, 'model')
    const effortConfigId = effortConfigIdFor(configOptions, 'thinkingEffort')
    const result = {
      ok: true,
      models,
      efforts: effortConfigId === null ? [] : selectOptions(configOptions, effortConfigId),
      effortConfigId,
      modelCurrent: currentValue(configOptions, 'model'),
      modelEfforts: {},
    }
    // Thinking-effort options are model-dependent: setting a model via ACP
    // returns that model's configOptions. Read each model's effort select so
    // the Settings page can show the right list as the user switches.
    for (const m of models) {
      try {
        await wire.setConfigOption('model', m.value, probeSignal)
        const id = effortConfigIdFor(wire.configOptions || [], 'thinkingEffort')
        result.modelEfforts[m.value] = id === null ? [] : selectOptions(wire.configOptions || [], id)
      } catch (_modelNotSelectable) {
        // A model the account cannot select does not break the catalog read.
        result.modelEfforts[m.value] = []
      }
    }
    return result
  } catch (error) {
    const detail = wire.safeDetail() ?? text(error) ?? stderrTail(stderr) ?? 'the mcode ACP server did not open a session'
    const reason = initializeOk ? 'session-unavailable' : 'startup-failed'
    spec.onError?.(error instanceof Error ? error : new Error(detail), reason)
    return { ok: false, reason, detail }
  } finally {
    child.stderr?.off('data', onStderr)
    wire.close()
    try { child.stdin?.end() } catch (_stdin) { /* concurrently closed */ }
    try { child.terminate() } catch (_terminate) { /* already gone */ }
    try { await child.waitForExit() } catch (_exit) { /* teardown outcome is not the probe result */ }
    await child.done?.catch(() => {})
    cleanupDir(cwd)
  }
}
