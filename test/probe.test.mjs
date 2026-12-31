import { test } from 'node:test'
import assert from 'node:assert/strict'
import { probeMcode, resolveProbeLaunch } from '../lib/probe.js'
import McodeSettingsService from '../lib/settings-service.js'

test('a missing CLI is reported before any process starts', async () => {
  const result = await probeMcode({
    launch: { prefixArgs: [], entry: 'C:/nowhere/mcode.js' },
    spawn: () => { throw new Error('must not spawn') },
    signal: new AbortController().signal,
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'mcode-missing')
  assert.match(result.detail, /not found/)
})

test('the probe launch honors a configured command', () => {
  assert.equal(resolveProbeLaunch({ command: 'C:/custom/mcode.js' }).entry, 'C:/custom/mcode.js')
  assert.ok(resolveProbeLaunch().entry.length > 0)
})

test('the settings service writes the provider row config', async () => {
  let written = { model: 'minimax/MiniMax-M3.1-Flash', effort: 'high' }
  const ctx = {
    // Cordis' Service base registers itself through ctx.reflect.provide.
    reflect: { provide() {} },
    configEditor: {
      configuration() {
        return [{
          entry: { options: { id: 'subagent-mcode' } },
          inherited: { command: 'C:/mcode/cli.js' },
          override: { ...written },
        }]
      },
      async edit(_entry, mutate) {
        written = mutate({ ...written })
      },
    },
    subprocess: { spawn() { throw new Error('not used') } },
  }
  const service = new McodeSettingsService(ctx, McodeSettingsService.Config({}))
  assert.equal(service.targetRowId, 'subagent-mcode')

  const saved = await service.save({ model: 'minimax/MiniMax-M2.1', effort: 'xhigh' }, new AbortController().signal)
  assert.deepEqual(written, { model: 'minimax/MiniMax-M2.1', effort: 'xhigh' })
  assert.deepEqual(saved, { model: 'minimax/MiniMax-M2.1', effort: 'xhigh' })

  // An empty selection clears the key so mcode's own default applies again.
  await service.save({ model: '', effort: '' }, new AbortController().signal)
  assert.deepEqual(written, {})
})

test('the settings service exposes the source-mode remote methods', () => {
  const marker = Object.getOwnPropertyDescriptor(
    McodeSettingsService.prototype,
    '@deepseek-ai/dsh-typert-protocol/remote-methods',
  )
  assert.ok(marker, 'the remote-methods marker is on the prototype')
  assert.deepEqual(marker.value.methods.map(m => m.method), ['probe', 'save'])
})
