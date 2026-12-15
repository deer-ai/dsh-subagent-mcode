// Minimal local subprocess seam for testing the provider end-to-end without
// installing it into the live profile. Mirrors the semantics the provider
// relies on: direct argv spawn (no shell), raw streams with 'pipe', whole
// process-tree termination, waitForExit resolves when the range is empty.
import { spawn } from 'node:child_process'

/** @param {import('@deepseek-ai/dsh-subprocess').SubprocessSpawnSpec} spec */
export function createTestSubprocess() {
  return {
    name: 'test-subprocess',
    inject: [],
    apply(ctx) {
      ctx.subprocess = {
        spawn(spec) {
          if (!spec.argv || spec.argv.length === 0) throw new Error('empty argv')
          const [command, ...args] = spec.argv
          const child = spawn(command, args, {
            cwd: spec.cwd,
            env: { ...scrubbedParentEnv(), ...(spec.env ?? {}) },
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          })
          let exitOutcome
          const done = new Promise((resolve, reject) => {
            child.once('error', reject)
            child.once('close', (exitCode, signal) => {
              exitOutcome = { exitCode, signal }
              resolve(exitOutcome)
            })
          })
          // Prevent unhandled rejection when the provider observes `done` late.
          done.catch(() => {})
          let terminated = false
          let exitSeen
          const exitPromise = new Promise((resolve) => { exitSeen = resolve })
          child.once('close', () => exitSeen(true))
          return {
            stdin: child.stdin,
            stdout: child.stdout,
            stderr: child.stderr,
            control: undefined,
            collected: {},
            done,
            terminate() {
              if (terminated || exitOutcome !== undefined) return
              terminated = true
              try { child.kill() } catch {}
              // Whole-range escalation: on Windows kill descendants via taskkill.
              if (process.platform === 'win32' && child.pid !== undefined) {
                const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
                killer.on('error', () => {})
              }
            },
            async waitForExit() {
              await exitPromise
              return true
            },
          }
        },
      }
    },
  }
}

/** Best-effort minimal scrub of credential-shaped env names. */
export function scrubbedParentEnv(env = process.env) {
  const out = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    if (/^(DSH_|DEEPSEEK_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|MINIMAX_API_KEY)/i.test(k)) continue
    out[k] = v
  }
  return out
}
