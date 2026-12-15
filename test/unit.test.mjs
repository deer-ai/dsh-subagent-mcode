import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { McodeAcpWire, MCODE_PERMISSION_MODES, DEFAULT_MCODE_PERMISSION_MODE } from '../lib/wire.js'
import { textTask, resolveMcodeLaunch, defaultMcodeLaunch, mcodeArgv, McodeRunFailure, mcodeStartupFailure } from '../lib/run.js'
import { Config } from '../lib/index.js'

/** Collect JSON lines written by the wire into parsed messages. */
function attachPeer(stream) {
  const messages = []
  let buffer = ''
  stream.on('data', (chunk) => {
    buffer += chunk.toString()
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      if (line.trim()) messages.push(JSON.parse(line))
    }
  })
  return messages
}

function makeWire({ permissionMode = 'bypass_permissions', model, effort } = {}) {
  const input = new PassThrough() // server -> client
  const output = new PassThrough() // client -> server
  const fromClient = attachPeer(output)
  const wire = new McodeAcpWire(input, output, permissionMode, model, effort)
  const reply = (id, result) => input.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
  const notify = (method, params) => input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  const request = (id, method, params) => input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  return { wire, input, output, fromClient, reply, notify, request }
}

test('Config defaults and validation', () => {
  const parsed = Config({})
  assert.equal(parsed.providerName, 'mcode')
  assert.equal(parsed.permissionMode, 'bypass_permissions')
  assert.equal(parsed.disposeGraceMs, 3000)
  assert.deepEqual(parsed.env, {})
  assert.throws(() => Config({ permissionMode: 'yolo' }))
  assert.deepEqual([...MCODE_PERMISSION_MODES], ['bypass_permissions', 'auto-approve', 'deny'])
  assert.equal(DEFAULT_MCODE_PERMISSION_MODE, 'bypass_permissions')
})

test('textTask accepts only non-empty text blocks', () => {
  assert.deepEqual(textTask([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), ['a', 'b'])
  assert.throws(() => textTask([]), /only text blocks/)
  assert.throws(() => textTask([{ type: 'image', data: 'x' }]), /only text blocks/)
  assert.throws(() => textTask([{ type: 'text', text: '   ' }]), /must not be empty/)
})

test('launch plan resolution', () => {
  const js = resolveMcodeLaunch('C:/x/cli.js', 'C:/node/node.exe')
  assert.deepEqual(js, { prefixArgs: ['C:/node/node.exe'], entry: 'C:/x/cli.js' })
  assert.deepEqual(mcodeArgv(js), ['C:/node/node.exe', 'C:/x/cli.js', 'acp'])
  const native = resolveMcodeLaunch('C:/x/mcode.exe')
  assert.deepEqual(native, { prefixArgs: [], entry: 'C:/x/mcode.exe' })
  assert.deepEqual(mcodeArgv(native), ['C:/x/mcode.exe', 'acp'])
  assert.throws(() => resolveMcodeLaunch('C:/x/mcode.cmd'), /shell shim/)
  assert.throws(() => resolveMcodeLaunch('C:/x/mcode.ps1'), /shell shim/)
})

test('default launch follows current pointer and prefers Volta Node', () => {
  const plan = defaultMcodeLaunch()
  assert.ok(plan.entry.endsWith('cli.js'), plan.entry)
  assert.match(plan.entry, /releases[\\/][^\\/]+[\\/]node_modules[\\/]@minimax-ai[\\/]code[\\/]cli\.js$/)
  assert.ok(plan.prefixArgs.length >= 1, 'node runtime present')
})

test('initialize, session, configure and prompt (happy path)', async () => {
  const { wire, fromClient, reply, notify } = makeWire({ model: 'minimax/MiniMax-M3.1-Flash', effort: 'low' })
  wire.start()
  const ac = new AbortController()

  const init = wire.initialize(ac.signal)
  await new Promise(r => setImmediate(r))
  assert.equal(fromClient[0].method, 'initialize')
  assert.equal(fromClient[0].params.protocolVersion, 1)
  reply(fromClient[0].id, { protocolVersion: 1, agentInfo: { name: 'minimax-code' } })
  await init

  const sess = wire.startSession('C:/work', ac.signal)
  await new Promise(r => setImmediate(r))
  const newReq = fromClient[1]
  assert.equal(newReq.method, 'session/new')
  assert.deepEqual(newReq.params, { cwd: 'C:/work', mcpServers: [] })
  reply(newReq.id, {
    sessionId: 'mvs_1',
    models: { availableModels: [{ modelId: 'minimax/MiniMax-M3.1-Flash' }, { modelId: 'minimax/MiniMax-M4' }] },
  })
  await sess

  const cfg = wire.configure(ac.signal)
  await new Promise(r => setImmediate(r))
  assert.equal(fromClient[2].method, 'session/set_config_option')
  assert.deepEqual(fromClient[2].params, { sessionId: 'mvs_1', configId: 'permissionMode', value: 'bypassPermissions' })
  reply(fromClient[2].id, { configOptions: [] })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(fromClient[3].params, { sessionId: 'mvs_1', configId: 'model', value: 'minimax/MiniMax-M3.1-Flash' })
  reply(fromClient[3].id, { configOptions: [] })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(fromClient[4].params, { sessionId: 'mvs_1', configId: 'thinkingEffort', value: 'low' })
  reply(fromClient[4].id, { configOptions: [] })
  await cfg

  const prompt = wire.runPrompt(['hello', 'world'], ac.signal)
  await new Promise(r => setImmediate(r))
  assert.equal(fromClient[5].method, 'session/prompt')
  assert.deepEqual(fromClient[5].params, {
    sessionId: 'mvs_1',
    prompt: [{ type: 'text', text: 'hello' }, { type: 'text', text: 'world' }],
  })
  notify('session/update', { sessionId: 'mvs_1', update: { sessionUpdate: 'agent_thought_chunk', messageId: 't', content: { type: 'text', text: 'thinking...' } } })
  notify('session/update', { sessionId: 'mvs_1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'first ' } } })
  notify('session/update', { sessionId: 'mvs_1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'answer' } } })
  notify('session/update', { sessionId: 'othersess', update: { sessionUpdate: 'agent_message_chunk', messageId: 'x', content: { type: 'text', text: 'LEAK' } } })
  notify('session/update', { sessionId: 'mvs_1', update: { sessionUpdate: 'tool_call', toolCallId: 'c1' } })
  reply(fromClient[5].id, { stopReason: 'end_turn' })
  const terminal = await prompt
  assert.deepEqual(terminal, { stopReason: 'completed' })
  assert.deepEqual(wire.collectOutput(), [{ type: 'text', text: 'first answer' }])
  wire.close()
})

test('configure uses native permission modes and skips model/effort when omitted', async () => {
  for (const [posture, native] of [['bypass_permissions', 'bypassPermissions'], ['auto-approve', 'auto'], ['deny', 'default']]) {
    const { wire, fromClient, reply } = makeWire({ permissionMode: posture })
    wire.start()
    wire.sessionId = 'mvs_1'
    const p = wire.configure(new AbortController().signal)
    await new Promise(r => setImmediate(r))
    assert.equal(fromClient.length, 1)
    assert.deepEqual(fromClient[0].params, { sessionId: 'mvs_1', configId: 'permissionMode', value: native })
    reply(fromClient[0].id, { configOptions: [] })
    await p
    wire.close()
  }
})

test('unknown model fails before configure requests are sent', async () => {
  const { wire, fromClient, reply } = makeWire({ model: 'minimax/Nope' })
  wire.start()
  const p = wire.startSession('C:/work', new AbortController().signal)
  await new Promise(r => setImmediate(r))
  reply(fromClient[0].id, { sessionId: 's', models: { availableModels: [{ modelId: 'minimax/MiniMax-M3.1-Flash' }] } })
  await assert.rejects(p, /not in the account's model directory/)
  wire.close()
})

test('stopReason mapping', async () => {
  const cases = {
    end_turn: { stopReason: 'completed' },
    max_tokens: { stopReason: 'max-tokens', category: 'limit' },
    max_turn_requests: { stopReason: 'error', category: 'limit' },
    refusal: { stopReason: 'refusal', category: 'product-error' },
    cancelled: { stopReason: 'aborted' },
    mystery: { stopReason: 'error', category: 'invalid-result' },
  }
  for (const [raw, mapped] of Object.entries(cases)) {
    const { wire, fromClient, reply } = makeWire()
    wire.start()
    wire.sessionId = 's'
    const p = wire.runPrompt(['x'], new AbortController().signal)
    await new Promise(r => setImmediate(r))
    reply(fromClient[0].id, { stopReason: raw })
    assert.deepEqual(await p, mapped, raw)
    wire.close()
  }
})

test('cancel is sent as a notification, not a request', async () => {
  const { wire, fromClient } = makeWire()
  wire.start()
  wire.sessionId = 's'
  wire.cancel()
  await new Promise(r => setImmediate(r))
  assert.equal(fromClient.length, 1)
  assert.equal(fromClient[0].method, 'session/cancel')
  assert.equal(fromClient[0].id, undefined, 'must not carry an id')
  assert.deepEqual(fromClient[0].params, { sessionId: 's' })
  wire.close()
})

test('JSON-RPC error responses are captured as bounded single-line details', async () => {
  const { wire, fromClient, reply } = makeWire({ effort: 'bogus' })
  wire.start()
  wire.sessionId = 's'
  const p = wire.configure(new AbortController().signal)
  await new Promise(r => setImmediate(r))
  reply(fromClient[0].id, { configOptions: [] })
  await new Promise(r => setImmediate(r))
  assert.equal(fromClient[1].params.configId, 'thinkingEffort')
  const req = fromClient[1]
  wire.input.write(`${JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'Invalid params: Thinking effort is not advertised for the selected model: bogus\nline2' } })}\n`)
  await assert.rejects(p, /Thinking effort is not advertised/)
  assert.equal(wire.safeDetail(), 'Invalid params: Thinking effort is not advertised for the selected model: bogus line2')
  wire.close()
})

test('permission requests: select allow options by kind, deny cancels', async () => {
  const approve = makeWire({ permissionMode: 'bypass_permissions' })
  approve.wire.sessionId = 's'
  const options = [
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  ]
  const chosen = await approve.wire.handleServerRequest('session/request_permission', { sessionId: 's', options })
  assert.deepEqual(chosen, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  assert.match(approve.wire.collectDiagnostic(), /decision: approved/)

  const auto = makeWire({ permissionMode: 'auto-approve' })
  auto.wire.sessionId = 's'
  assert.deepEqual(
    await auto.wire.handleServerRequest('session/request_permission', { sessionId: 's', options: [{ optionId: 'deny', kind: 'reject_once' }, { optionId: 'allow-always', kind: 'allow_always' }] }),
    { outcome: { outcome: 'selected', optionId: 'allow-always' } },
  )

  const deny = makeWire({ permissionMode: 'deny' })
  deny.wire.sessionId = 's'
  assert.deepEqual(
    await deny.wire.handleServerRequest('session/request_permission', { sessionId: 's', options: [{ optionId: 'allow-once', kind: 'allow_once' }] }),
    { outcome: { outcome: 'cancelled' } },
  )
  assert.match(deny.wire.collectDiagnostic(), /decision: denied/)

  const none = makeWire({ permissionMode: 'auto-approve' })
  none.wire.sessionId = 's'
  assert.deepEqual(
    await none.wire.handleServerRequest('session/request_permission', { sessionId: 's', options: [{ optionId: 'deny', kind: 'reject_once' }] }),
    { outcome: { outcome: 'cancelled' } },
  )

  const other = makeWire()
  other.wire.sessionId = 's'
  await assert.rejects(
    other.wire.handleServerRequest('session/request_permission', { sessionId: 'other', options: [] }),
    /another session/,
  )
  await assert.rejects(
    approve.wire.handleServerRequest('fs/read_text_file', { sessionId: 's' }),
    /unsupported ACP request/,
  )
  approve.wire.close(); auto.wire.close(); deny.wire.close(); none.wire.close(); other.wire.close()
})

test('output selection ignores thoughts and empty answers', async () => {
  const { wire, notify } = makeWire()
  wire.sessionId = 's'
  wire.start()
  notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_thought_chunk', messageId: 't', content: { type: 'text', text: 'THOUGHT' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(wire.collectOutput(), [])
  notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'a', content: { type: 'text', text: 'answer' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(wire.collectOutput(), [{ type: 'text', text: 'answer' }])
  wire.close()
})

test('startup failure helper produces safe fixed facts', () => {
  const failure = mcodeStartupFailure(new Error('secret detail'))
  assert.ok(failure instanceof McodeRunFailure)
  assert.equal(failure.message, 'subagent-mcode: Product subagent failure (product: MiniMax Code; stage: initialize; category: unknown)')
})
