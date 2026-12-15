/**
 * One-shot MiniMax Code child lifecycle: spawn the real `mcode acp` through
 * the subprocess seam, publish only after initialization, session creation and
 * configuration, flatten post-publication failures into results, and dispose
 * to whole-range quiescence.
 *
 * @module @deer-ai/dsh-subagent-mcode/run
 */

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  settleRunResult,
  subprocessRunHandle,
} from '@deepseek-ai/dsh-subagent'
import { McodeAcpWire, DEFAULT_MCODE_PERMISSION_MODE } from './wire.js'

/** Default grace between subprocess termination tiers. */
export const DEFAULT_DISPOSE_GRACE_MS = 3_000

/**
 * @typedef {{
 *   stage: 'initialize'|'session-start'|'configure'|'prompt'|'process'|'teardown',
 *   category: 'unknown'|'process'|'transport'|'product-error'|'invalid-result'|'limit',
 *   httpStatus?: number,
 *   outcome?: {exitCode?: number|null, signal?: string|null},
 *   detail?: string
 * }} McodeFailureFacts
 */

/**
 * @param {McodeFailureFacts} facts
 * @returns {string}
 */
function failureDiagnostic(facts) {
  const fields = [
    'product: MiniMax Code',
    `stage: ${facts.stage}`,
    `category: ${facts.category}`,
  ]
  if (facts.httpStatus !== undefined) {
    fields.push(`HTTP status: ${facts.httpStatus}`)
  }
  if (facts.outcome !== undefined && facts.outcome !== null) {
    if (facts.outcome.exitCode !== null && facts.outcome.exitCode !== undefined) {
      fields.push(`exit code: ${facts.outcome.exitCode}`)
    }
    if (facts.outcome.signal !== null && facts.outcome.signal !== undefined) {
      fields.push(`signal: ${facts.outcome.signal}`)
    }
  }
  const base = `Product subagent failure (${fields.join('; ')})`
  return facts.detail === undefined ? base : `${base}: ${facts.detail}`
}

/** Fixed safe startup facts for an unpublished Host failure. */
export class McodeRunFailure extends Error {
  /**
   * @param {McodeFailureFacts} facts
   * @param {unknown} [cause]
   */
  constructor(facts, cause) {
    super(`subagent-mcode: ${failureDiagnostic(facts)}`, cause === undefined ? undefined : { cause })
    this.name = 'McodeRunFailure'
    this.facts = facts
  }
}

/**
 * Hide an unpublished Host failure behind fixed safe startup facts.
 * @param {unknown} cause
 * @returns {Error}
 */
export function mcodeStartupFailure(cause) {
  return new McodeRunFailure({ stage: 'initialize', category: 'unknown' }, cause)
}

/**
 * The mcode release-layout install root. On Windows the install is
 * `%USERPROFILE%\.minimax-code` (override with `MINIMAX_CODE_HOME`); the npm
 * `mcode.ps1`/`mcode.cmd` launchers there are shell shims that pin a specific
 * Node binary, which the subprocess seam cannot spawn directly.
 * @returns {string}
 */
export function mcodeInstallRoot(env = process.env) {
  return env.MINIMAX_CODE_HOME || join(homedir(), '.minimax-code')
}

/**
 * Node candidates for running the mcode JavaScript entry. The release's
 * `.mcode-launcher.ps1` pins the Node used to install it; the Volta location
 * and the release-local `node` are the stable equivalents.
 * @param {string} root
 * @param {string} releaseDir
 * @param {NodeJS.ProcessEnv} env
 * @returns {string[]}
 */
function nodeCandidates(root, releaseDir, env) {
  const candidates = []
  const programFiles = env.ProgramFiles || env.PROGRAMFILES
  if (process.platform === 'win32' && programFiles) {
    candidates.push(join(programFiles, 'Volta', 'node.exe'))
  }
  candidates.push(join(releaseDir, process.platform === 'win32' ? 'node.exe' : 'node'))
  candidates.push(join(root, process.platform === 'win32' ? 'node.exe' : 'node'))
  return candidates.filter(candidate => existsSync(candidate))
}

/**
 * Resolve the default launch plan for this machine's mcode install:
 * `{ prefixArgs, entry }` where the child argv is
 * `[...prefixArgs, entry, 'acp']`.
 * @param {{env?: NodeJS.ProcessEnv, readFile?: typeof readFileSync}} [options]
 * @returns {{prefixArgs: string[], entry: string}}
 */
export function defaultMcodeLaunch(options = {}) {
  const env = options.env ?? process.env
  const root = mcodeInstallRoot(env)
  let release
  try {
    const pointer = join(root, 'current')
    release = existsSync(pointer) ? readFileSync(pointer, 'utf8').trim() : undefined
  } catch (_unreadableReleasePointer) {
    release = undefined
  }
  const releaseDir = release !== undefined
    ? join(root, 'releases', release)
    : join(root, 'releases', 'current')
  const entry = join(releaseDir, 'node_modules', '@minimax-ai', 'code', 'cli.js')
  return { prefixArgs: [nodeCandidates(root, releaseDir, env)[0] ?? process.execPath], entry }
}

/**
 * Normalize a configured `command` (absolute path to a native mcode
 * executable or to its `cli.js` JavaScript entry) into a launch plan.
 * @param {string} command
 * @param {string|undefined} node override used for a JavaScript entry
 * @returns {{prefixArgs: string[], entry: string}}
 */
export function resolveMcodeLaunch(command, node) {
  const ext = extname(command).toLowerCase()
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    return { prefixArgs: [node ?? process.execPath], entry: command }
  }
  if (ext === '.cmd' || ext === '.bat' || ext === '.ps1' || ext === '.sh') {
    // The subprocess seam spawns argv directly without a shell, so installer
    // shims cannot be executed. Point `command` at the package entry instead.
    throw new Error(
      `subagent-mcode: command "${command}" is a shell shim; pass the absolute path to the JavaScript cli.js or a native executable`,
    )
  }
  return { prefixArgs: [], entry: command }
}

/** True when the entry is a script that needs a JavaScript runtime. */
export function needsNodeRuntime(entry) {
  const ext = extname(entry).toLowerCase()
  return ext === '.js' || ext === '.mjs' || ext === '.cjs'
}

/**
 * Fully resolved inputs for one `mcode acp` run.
 * @typedef {{
 *   cwd: string,
 *   command: {prefixArgs: string[], entry: string},
 *   model?: string,
 *   effort?: string,
 *   permissionMode: string,
 *   env: Record<string, string>,
 *   disposeGraceMs: number,
 *   spawn: (spec: any) => any,
 *   onError?: (error: Error, stopReason: string) => void
 * }} McodeRunSpec
 */

/**
 * @param {unknown} value
 * @returns {Error}
 */
function thrown(value) {
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Validate and preserve the one-shot task before crossing the process
 * boundary.
 * @param {readonly Array<{type: string, text?: string}>} prompt
 * @returns {string[]} the exact non-empty text block sequence.
 */
export function textTask(prompt) {
  if (prompt.length === 0) {
    throw new Error('subagent-mcode: the one-shot task must contain only text blocks')
  }
  const texts = []
  for (const block of prompt) {
    if (block.type !== 'text') {
      throw new Error('subagent-mcode: the one-shot task must contain only text blocks')
    }
    texts.push(block.text)
  }
  if (texts.every(text => text.trim().length === 0)) {
    throw new Error('subagent-mcode: the one-shot task must not be empty')
  }
  return texts
}

/**
 * Close the private wire, terminate the managed range, and wait for the
 * subprocess owner to prove it is quiescent.
 * @param {McodeAcpWire} wire
 * @param {any} child
 */
async function disposeMcodeChild(wire, child) {
  wire.close()
  /** @type {{exitCode?: number|null, signal?: string|null}|undefined} */
  let outcome
  void child.done.then(
    (value) => { outcome = value },
    () => {},
  )
  try {
    child.stdin?.end()
  } catch (_stdinAlreadyClosed) {
    // A concurrently closed stdin does not change range ownership below.
  }
  child.terminate()
  try {
    await child.waitForExit()
  } catch (error) {
    throw new McodeRunFailure({ stage: 'teardown', category: 'unknown', outcome }, thrown(error))
  }
  await child.done.catch(() => {})
}

/**
 * Build child argv from the launch plan.
 * @param {{prefixArgs: string[], entry: string}} command
 * @returns {string[]}
 */
export function mcodeArgv(command) {
  return [...command.prefixArgs, command.entry, 'acp']
}

/**
 * Start the real `mcode acp` child and publish its one-shot run.
 * @param {{prompt: readonly Array<{type: string, text?: string}>, cwd: string, signal: AbortSignal}} request
 * @param {McodeRunSpec} spec
 * @returns {Promise<import('@deepseek-ai/dsh-subagent').SubagentRun>}
 */
export async function startMcodeRun(request, spec) {
  const texts = textTask(request.prompt)
  if (request.signal.aborted) {
    throw new Error('subagent-mcode: request was aborted before ACP server startup')
  }
  if (!existsSync(spec.command.entry)) {
    throw new McodeRunFailure({
      stage: 'initialize',
      category: 'process',
    }, new Error(`subagent-mcode: mcode entry not found at ${spec.command.entry}`))
  }
  for (const binary of spec.command.prefixArgs) {
    if (!existsSync(binary)) {
      throw new McodeRunFailure({
        stage: 'initialize',
        category: 'process',
      }, new Error(`subagent-mcode: mcode runtime not found at ${binary}`))
    }
  }

  let child
  try {
    child = spec.spawn({
      argv: mcodeArgv(spec.command),
      cwd: spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: spec.disposeGraceMs,
      env: spec.env,
    })
  } catch (error) {
    throw new McodeRunFailure({ stage: 'initialize', category: 'process' }, thrown(error))
  }

  const wire = new McodeAcpWire(
    child.stdout,
    child.stdin,
    spec.permissionMode,
    spec.model,
    spec.effort,
  )
  const onStderr = (chunk) => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    try {
      // Synchronous fd forwarding preserves byte order without owning a
      // backpressure queue.
      writeFileSync(process.stderr.fd, bytes)
    } catch (_hostStderrWriteFailed) {
      // Host stderr is an observation sink, not a child-run failure authority.
    }
  }
  const onStderrError = () => {
    // Stderr observation is auxiliary. JSON-RPC and child.done remain the
    // only terminal authorities if the diagnostic stream itself fails.
  }
  child.stderr?.on('data', onStderr)
  child.stderr?.on('error', onStderrError)
  /** @returns {Promise<void>} */
  const disposeProcess = async () => {
    try {
      await disposeMcodeChild(wire, child)
      // Let stderr already queued by the process close reach the Host before
      // its forwarding listeners are detached.
      await new Promise((resolve) => { setImmediate(resolve) })
    } finally {
      child.stderr?.off('data', onStderr)
      child.stderr?.off('error', onStderrError)
    }
  }

  /** @type {McodeFailureFacts|undefined} */
  let processFailureFacts
  const processFailure = child.done.then(
    (outcome) => {
      processFailureFacts = { stage: 'process', category: 'process', outcome }
      throw new McodeRunFailure(processFailureFacts)
    },
    (error) => {
      processFailureFacts = { stage: 'process', category: 'unknown' }
      throw new McodeRunFailure(processFailureFacts, thrown(error))
    },
  )
  // A normal post-result dispose also closes the process. Keep its expected
  // late rejection observed when the terminal result settles first.
  processFailure.catch(() => {})

  const runAbort = new AbortController()
  const requestCancel = () => {
    if (runAbort.signal.aborted) return
    runAbort.abort(new Error('subagent-mcode: run cancelled locally'))
    wire.cancel()
  }
  const onAbort = () => { requestCancel() }
  request.signal.addEventListener('abort', onAbort, { once: true })

  let startupStage = /** @type {'initialize'|'session-start'|'configure'} */ ('initialize')
  try {
    wire.start()
    await Promise.race([wire.initialize(request.signal), processFailure])
    startupStage = 'session-start'
    await Promise.race([wire.startSession(spec.cwd, request.signal), processFailure])
    startupStage = 'configure'
    await Promise.race([wire.configure(request.signal), processFailure])
  } catch (error) {
    request.signal.removeEventListener('abort', onAbort)
    const cancelledBeforeCleanup = runAbort.signal.aborted
    if (!(error instanceof McodeRunFailure) && !cancelledBeforeCleanup) {
      // Node reports stdout EOF before the child close that owns its outcome.
      await new Promise((resolve) => { setImmediate(resolve) })
    }
    const failure = new McodeRunFailure({
      stage: startupStage,
      category: 'unknown',
      ...(wire.safeDetail() === undefined ? {} : { detail: wire.safeDetail() }),
      outcome: error instanceof McodeRunFailure
        ? error.facts.outcome
        : processFailureFacts?.outcome,
    }, thrown(error))
    try {
      await disposeProcess()
    } catch (disposeError) {
      const cleanupFailure = thrown(disposeError)
      throw new AggregateError(
        [failure, cleanupFailure],
        `${failure.message}; ${cleanupFailure.message}`,
      )
    }
    if (cancelledBeforeCleanup) {
      throw new Error('subagent-mcode: request was aborted before run publication')
    }
    try {
      request.signal.throwIfAborted()
    } catch {
      throw new Error('subagent-mcode: request was aborted before run publication')
    }
    throw failure
  }

  const collectOutput = () => wire.collectOutput()
  /** @type {string|undefined} */
  let diagnostic
  /**
   * @param {McodeFailureFacts} facts
   * @returns {string}
   */
  const recordFailureDiagnostic = (facts) => {
    const failure = failureDiagnostic(facts)
    const permission = wire.collectDiagnostic()
    diagnostic = permission === undefined
      ? failure
      : `${failure}\n${permission}`
    return diagnostic
  }
  /**
   * @param {McodeFailureFacts} facts
   * @returns {McodeFailureFacts}
   */
  const withProcessOutcome = (facts) => {
    const outcome = processFailureFacts?.outcome
    return outcome === undefined ? facts : { ...facts, outcome }
  }
  const publishedProcessFailure = processFailure.catch(
    async (error) => {
      // Frames already queued by the exiting server remain authoritative.
      await new Promise((resolve) => { setImmediate(resolve) })
      throw error
    },
  )
  const result = settleRunResult({
    attempt: async () => {
      try {
        const terminal = await Promise.race([
          wire.runPrompt(texts, runAbort.signal),
          publishedProcessFailure,
        ])
        if (terminal.stopReason === 'completed') {
          const output = collectOutput()
          if (output.length === 0) {
            throw new McodeRunFailure({
              stage: 'prompt',
              category: 'invalid-result',
            }, new Error('subagent-mcode: MiniMax Code completed without an answer'))
          }
          return { output, stopReason: 'completed' }
        }
        if (terminal.stopReason === 'aborted') {
          return { output: collectOutput(), stopReason: 'aborted' }
        }
        // Let stderr already queued with the terminal frame reach the Host
        // before the non-completed result settles.
        await new Promise((resolve) => { setImmediate(resolve) })
        const facts = withProcessOutcome({
          stage: 'prompt',
          category: terminal.category === undefined ? 'unknown' : terminal.category,
        })
        const output = collectOutput()
        return {
          output,
          stopReason: terminal.stopReason === 'error' ? 'error' : terminal.stopReason,
          diagnostic: recordFailureDiagnostic(facts),
        }
      } catch (error) {
        // Give stderr data already queued in Node one turn to reach the Host
        // before error settlement.
        await new Promise((resolve) => { setImmediate(resolve) })
        const endedBeforeTerminal = wire.endedBeforeTerminal()
        const facts = error instanceof McodeRunFailure
          ? error.facts
          : withProcessOutcome({
            stage: 'prompt',
            category: endedBeforeTerminal && processFailureFacts !== undefined
              ? 'process'
              : 'transport',
            ...(wire.safeDetail() === undefined ? {} : { detail: wire.safeDetail() }),
          })
        recordFailureDiagnostic(facts)
        throw error instanceof McodeRunFailure
          ? error
          : new McodeRunFailure(facts, thrown(error))
      }
    },
    collectOutput,
    collectDiagnostic: () => diagnostic,
    cancelled: () => runAbort.signal.aborted,
    onError: spec.onError,
    signal: request.signal,
    onAbort,
  })

  return subprocessRunHandle({
    id: brandString(randomUUID()),
    result,
    signal: request.signal,
    onAbort,
    requestCancel,
    teardown: disposeProcess,
  })
}

export { DEFAULT_MCODE_PERMISSION_MODE }
