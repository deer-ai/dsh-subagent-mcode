// End-to-end exercise of the provider over a real `mcode acp` process.
// Usage: node test/e2e.mjs <ok|bad-model|bad-effort|cancel>
// Requires a signed-in local mcode install. Uses an in-memory subprocess seam
// so the test does not depend on installing anything into the live profile.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, Config } from '../lib/index.js'
import { createTestSubprocess } from './support/test-subprocess.js'

const seamHost = {}
createTestSubprocess().apply(seamHost)

let provider
const ctx = {
  subagents: { registerProvider(p) { provider = p } },
  subprocess: seamHost.subprocess,
  logger: { warn(...args) { console.log('WARN', ...args) } },
}

function install(config) {
  apply(ctx, Config({ providerName: 'mcode', ...config }))
  return provider
}

async function run(prompt, { abortAfterMs } = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'mcode-e2e-'))
  const ac = new AbortController()
  const handle = await provider.start({
    prompt: [{ type: 'text', text: prompt }],
    cwd: workspace,
    signal: ac.signal,
  })
  if (abortAfterMs !== undefined) {
    setTimeout(() => ac.abort(new Error('test cancel')), abortAfterMs)
  }
  try {
    return await handle.result
  } finally {
    await handle.dispose()
  }
}

const mode = process.argv[2] ?? 'ok'
if (mode === 'ok') {
  install({})
  const result = await run('Reply with exactly: MCODE_E2E_OK')
  console.log(JSON.stringify(result, null, 2))
  assert.equal(result.stopReason, 'completed')
  assert.match(result.output[0].text, /MCODE_E2E_OK/)
} else if (mode === 'bad-model') {
  install({ model: 'minimax/Does-Not-Exist' })
  await assert.rejects(run('hi'), (error) => {
    console.log('startup failure:', error.message, '\n cause:', error.cause?.message)
    return /stage: session-start/.test(error.message)
      && /not in the account's model directory/.test(String(error.cause?.message))
  })
} else if (mode === 'bad-effort') {
  install({ effort: 'bogus' })
  await assert.rejects(run('hi'), (error) => {
    console.log('startup failure:', error.message)
    return /stage: configure/.test(error.message)
      && /Thinking effort is not advertised/.test(String(error.cause?.message))
  })
} else if (mode === 'cancel') {
  install({})
  const result = await run(
    'Count slowly from 1 to 300, outputting each number on its own line, then reply COUNT_DONE.',
    { abortAfterMs: 2500 },
  )
  console.log(JSON.stringify(result, null, 2))
  assert.equal(result.stopReason, 'aborted')
} else {
  throw new Error(`unknown mode: ${mode}`)
}
console.log('E2E_OK', mode)
