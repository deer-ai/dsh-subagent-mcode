/**
 * Browser half of the MiniMax Code subagent: the Settings form on the bundle's
 * detail page. It registers a `plugins.bundle.config` entry keyed by this
 * package and talks to the host `mcode` Remote (source-mode) to list the
 * account's models and thinking-effort levels and persist the chosen defaults.
 * Sign-in is no longer checked here; the mcode CLI surfaces sign-in errors on
 * a real run.
 *
 * The page copies the official Models settings' auxiliary card (rowCard +
 * sectionHeader + auxiliaryRow + preferenceTrigger, token-for-token) and its
 * write-on-select behavior: a selection is persisted immediately through the
 * `save` Remote, with a transient "保存中…" status and an error line on
 * failure — there is no save button.
 *
 * The Remote contribution below is hand-written (no build step): parameters use
 * identity strict codecs and results pass through as `src-json`, which the
 * client gateway only checks for `mode === 'strict'` on inputs and never
 * decodes for `src-json` results.
 *
 * @module @deer-ai/dsh-subagent-mcode/client
 */
window.__ModuleLoader__.load({
  id: '@deer-ai/dsh-subagent-mcode',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const P = require('@deepseek-ai/dsh-client-ui-primitives')
    const PKG = '@deer-ai/dsh-subagent-mcode'
    const NS = 'mcodeSettings'
    /** MiniMax Code product homepage (the CLI install entry is linked from it). */
    const CLI_URL = 'https://www.minimax.io'

    const locales = {
      zh: {
        sectionTitle: '模型',
        sectionIntro: '默认模型与推理等级在本页设置，委派单个任务时仍可覆盖。',
        rowLabel: '选择模型',
        model: '模型',
        modelDefault: '跟随 mcode 默认',
        effort: '推理等级',
        effortDefault: '默认',
        noEffort: '该模型未提供推理等级选项',
        checking: '正在读取可用模型…',
        checkFailed: '无法读取可用模型',
        retry: '重试',
        applying: '保存中…',
        saveFailed: '保存失败',
        installTitle: '尚未安装 MiniMax Code',
        installIntro: '本插件通过本机 MiniMax Code CLI 的 ACP 接口运行，安装后才能选择默认模型。',
        installSteps: '安装后先在终端运行 mcode 完成登录，再回到本页点「重新检测」。',
        installLink: '前往 MiniMax Code 获取 CLI',
        recheck: '重新检测',
      },
      en: {
        sectionTitle: 'Models',
        sectionIntro: 'Set the default model and reasoning level here, and a single delegated task can still override them.',
        rowLabel: 'Select model',
        model: 'Model',
        modelDefault: 'Follow mcode default',
        effort: 'Reasoning levels',
        effortDefault: 'Default',
        noEffort: 'This model advertises no reasoning-level option',
        checking: 'Reading available models…',
        checkFailed: 'Could not read available models',
        retry: 'Retry',
        applying: 'Saving…',
        saveFailed: 'Save failed',
        installTitle: 'MiniMax Code is not installed',
        installIntro: 'This plugin runs the mcode CLI on this machine over ACP, so a model can be chosen only after you install it.',
        installSteps: 'Install it, run mcode in a terminal and finish sign-in, then come back and press Recheck.',
        installLink: 'Get the MiniMax Code CLI',
        recheck: 'Recheck',
      },
    }

    // Hand-written source-mode contribution. `probe` takes no business
    // arguments; `save` takes one JSON object. Results are plain JSON.
    const identityStrict = (symbol) => ({
      mode: 'strict',
      typeSymbol: symbol,
      create: () => ({ parse: (value) => value }),
    })
    const contribution = {
      package: PKG,
      descriptors: [
        {
          id: `${PKG}#mcode/probe`,
          service: 'mcode',
          namespace: 'mcode',
          method: 'probe',
          invocation: { kind: 'direct' },
          parameters: [],
          cancellation: { parameter: 'signal' },
          result: { mode: 'src-json' },
        },
        {
          id: `${PKG}#mcode/save`,
          service: 'mcode',
          namespace: 'mcode',
          method: 'save',
          invocation: { kind: 'direct' },
          parameters: [
            { name: 'input', wire: 'input', source: 'json', codec: identityStrict(`${PKG}#SaveInput`) },
          ],
          cancellation: { parameter: 'signal' },
          result: { mode: 'src-json' },
        },
      ],
    }

    // The card, header, row, and trigger styles are copied from the official
    // Models settings (dsh-client-ui-settings-models AuxiliaryModels +
    // ModelsSection.module.css): rowCard/sectionHeader/auxiliaryRow plus the
    // plugin-tasks 13px/20px override, and the 36px borderless trigger.
    const css = `
.mc-settings{max-width:720px;display:flex;flex-direction:column;gap:24px;color:var(--dsw-alias-label-primary)}
.mc-card{border:0.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);border-radius:var(--dsw-radius-xl);padding:12px 14px;display:flex;flex-direction:column;gap:16px}
.mc-section-header{display:flex;flex-direction:column;gap:4px}
.mc-row-name{font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary);margin:0}
.mc-intro{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.mc-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.55fr) minmax(0,8.5rem);align-items:center;gap:8px;overflow-wrap:anywhere;font-size:13px;line-height:20px}
.mc-row-label{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.mc-trigger{display:flex;align-items:center;justify-content:space-between;width:100%;height:36px;padding:0 14px;border:0;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}
.mc-trigger>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-trigger>svg{flex:none}
@media (hover:hover){.mc-trigger:hover:enabled{background:var(--dsw-alias-interactive-bg-hover)}}
.mc-trigger:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
.mc-trigger[aria-busy='true']{cursor:progress}
.mc-chevron{color:var(--dsw-alias-label-tertiary)}
.mc-status{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.mc-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.mc-hint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:18px}
.mc-checking{display:flex;align-items:center;gap:8px;padding:8px 0}
.mc-install{display:flex;flex-direction:column;gap:10px}
.mc-install-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.mc-install-link{display:inline-flex;align-items:center;height:36px;padding:0 14px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;text-decoration:none}
@media (hover:hover){.mc-install-link:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.mc-recheck{display:inline-flex;align-items:center;height:36px;padding:0 14px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.mc-recheck:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
`

    /**
     * Official-styled full-width selector: a `preferenceTrigger`-style button
     * driving a portal `Menu` — the same pair the Models settings' auxiliary
     * rows use for their model and reasoning-level dropdowns.
     */
    function SelectMenu({ label, value, items, disabled, busy, onChange }) {
      const [open, setOpen] = React.useState(false)
      const valueLabel = (items.find(item => item.id === value) || {}).label ?? label
      const anchor = h('button', {
        type: 'button',
        className: 'mc-trigger',
        'aria-label': label,
        'aria-busy': busy || undefined,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        disabled,
        onClick: () => setOpen(v => !v),
      },
        h('span', null, valueLabel),
        h(P.IconChevronDownOutlineRegular, { className: 'mc-chevron' }),
      )
      return h(P.Menu, {
        open,
        onClose: () => setOpen(false),
        items,
        selectedId: value,
        onSelect: (id) => { setOpen(false); if (id !== value) onChange(id) },
        portal: true,
        autoFocus: true,
        minWidthFromAnchor: true,
        anchor,
      })
    }

    function Settings(props) {
      const { t, probe, save } = props
      const [status, setStatus] = React.useState(null)
      const [checking, setChecking] = React.useState(true)
      const [probeError, setProbeError] = React.useState(null)
      // `missingCli` separates "mcode is not installed" from every other
      // probe failure: the former is answered with an install guide instead of
      // model selectors, because there is nothing to select yet.
      const [missingCli, setMissingCli] = React.useState(false)
      const [model, setModel] = React.useState('')
      const [effort, setEffort] = React.useState('')
      const [saving, setSaving] = React.useState(false)
      const [saveError, setSaveError] = React.useState(null)
      const alive = React.useRef(true)
      // Re-entry guards live in refs so runProbe's identity stays stable
      // across probe/save state changes; a state-dependent callback would make
      // the mount effect re-run on every state change and restart the probe
      // forever ("正在读取可用模型…" never clears).
      const probing = React.useRef(false)
      const savingRef = React.useRef(false)

      const runProbe = React.useCallback(async () => {
        if (probing.current || savingRef.current) return
        probing.current = true
        setChecking(true)
        setSaveError(null)
        try {
          const result = await probe()
          if (!alive.current) return
          // A `src-json` Remote can hand back the probe payload either as an
          // outer failure (`result.ok === false`) or as a successful call whose
          // payload reports `ok: false`. Accept both shapes.
          const payload = result.value
          const reported = payload !== null && typeof payload === 'object' ? payload : null
          const failed = result.ok === false || (reported !== null && reported.ok === false)
          if (failed) {
            setStatus(null)
            const missing = reported !== null && reported.reason === 'mcode-missing'
            setMissingCli(missing)
            setProbeError(missing
              ? null
              : ((reported && reported.detail) || (result.error && result.error.message) || t('checkFailed')))
          } else {
            setStatus(reported)
            setMissingCli(false)
            setProbeError(null)
            setModel((reported && reported.configModel) || '')
            setEffort((reported && reported.configEffort) || '')
          }
        } catch (error) {
          if (!alive.current) return
          setStatus(null)
          setMissingCli(false)
          setProbeError((error && error.message) || t('checkFailed'))
        } finally {
          probing.current = false
          if (alive.current) setChecking(false)
        }
      }, [probe, t])

      React.useEffect(() => {
        alive.current = true
        runProbe()
        return () => { alive.current = false }
      }, [runProbe])

      /** Persist a selection immediately (official write-on-select). */
      const apply = React.useCallback(async (nextModel, nextEffort) => {
        if (savingRef.current) return
        savingRef.current = true
        setSaving(true)
        setSaveError(null)
        try {
          const result = await save({ model: nextModel, effort: nextEffort })
          if (!alive.current) return
          if (!result.ok) {
            setSaveError((result.error && result.error.message) || t('saveFailed'))
          } else {
            setModel(result.value.model || '')
            setEffort(result.value.effort || '')
          }
        } catch (error) {
          if (!alive.current) return
          setSaveError((error && error.message) || t('saveFailed'))
        } finally {
          savingRef.current = false
          if (alive.current) setSaving(false)
        }
      }, [save, t])

      const models = (status && status.models) || []
      // Effort (thinkingEffort) options depend on the selected model. The
      // probe read each model's options; a specific model uses its own list,
      // while "follow mcode default" uses the default model's list.
      const modelEfforts = (status && status.modelEfforts) || {}
      const efforts = model
        ? (modelEfforts[model] || [])
        : (status && status.efforts) || []

      const modelItems = [
        // Group label inside the dropdown (the field label itself is not
        // shown as a row label, mirroring the official auxiliary rows).
        { type: 'label', id: 'mc-model-group', text: t('model') },
        { id: '', label: t('modelDefault') },
        ...models.map(option => ({ id: option.value, label: option.name || option.value })),
      ]
      const effortItems = [
        { type: 'label', id: 'mc-effort-group', text: t('effort') },
        { id: '', label: t('effortDefault') },
        ...efforts.map(option => ({ id: option.value, label: option.name || option.value })),
      ]

      const disabled = checking || status === null || saving
      // No install, no model selectors: guide the user to install mcode.
      const guide = status === null && missingCli
      const handleModelChange = (nextModel) => {
        setModel(nextModel)
        // A model change clears the row's effort (official behavior), then
        // both values are persisted in one write.
        const nextEfforts = nextModel
          ? (modelEfforts[nextModel] || [])
          : ((status && status.efforts) || [])
        const nextEffort = effort && nextEfforts.some(option => option.value === effort) ? effort : ''
        setEffort(nextEffort)
        apply(nextModel, nextEffort)
      }
      const handleEffortChange = (nextEffort) => {
        setEffort(nextEffort)
        apply(model, nextEffort)
      }

      return h(React.Fragment, null,
        h('style', null, css),
        h('div', { className: 'mc-settings' },
          h('section', {
            className: 'mc-card',
            'aria-label': guide ? t('installTitle') : t('sectionTitle'),
            'aria-busy': checking || saving || undefined,
          },
            h('div', { className: 'mc-section-header' },
              h('h3', { className: 'mc-row-name' }, guide ? t('installTitle') : t('sectionTitle')),
              h('p', { className: 'mc-intro' }, guide ? t('installIntro') : t('sectionIntro'))),
            checking
              ? h('div', { className: 'mc-checking' },
                  h(P.StateDot, { state: 'ongoing', size: 13 }),
                  h('span', null, t('checking')))
              : guide
                ? h('div', { className: 'mc-install' },
                    h('p', { className: 'mc-hint' }, t('installSteps')),
                    h('div', { className: 'mc-install-actions' },
                      h('a', {
                        className: 'mc-install-link',
                        href: CLI_URL,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                      }, t('installLink')),
                      h('button', {
                        type: 'button',
                        className: 'mc-recheck',
                        disabled: checking,
                        onClick: runProbe,
                      }, t('recheck'))))
                : status === null
                ? h(P.FailureNotice, {
                  message: probeError,
                  retryLabel: t('retry'),
                  retryBusy: false,
                  onRetry: runProbe,
                })
                : h('div', { className: 'mc-row' },
                    h('span', { className: 'mc-row-label' }, t('rowLabel')),
                    h(SelectMenu, {
                      label: t('model'),
                      value: model,
                      items: modelItems,
                      disabled,
                      busy: saving,
                      onChange: handleModelChange,
                    }),
                    efforts.length > 0
                      ? h(SelectMenu, {
                        label: t('effort'),
                        value: effort,
                        items: effortItems,
                        disabled,
                        busy: saving,
                        onChange: handleEffortChange,
                      })
                      : h('span', { className: 'mc-hint' }, t('noEffort'))),
            saving
              ? h('p', { className: 'mc-status', role: 'status' }, t('applying'))
              : null,
            saveError !== null
              ? h('p', { className: 'mc-error', role: 'alert' }, saveError)
              : null),
        ),
      )
    }

    function registerUi(ctx) {
      ctx.effect(() => ctx.locale.register(NS, locales))
      const mcode = ctx.remote.mcode
      const verbs = {
        probe: () => mcode.probe(),
        save: (input) => mcode.save(input),
      }
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: PKG,
        locale: NS,
        inject: () => verbs,
      }, Settings))
    }

    async function apply(ctx) {
      const disposeRemote = await ctx.remote.$mount(contribution)
      const ui = ctx.inject(['remote:mcode', 'slots', 'locale'], registerUi)
      try {
        await ui
      } catch (error) {
        await ui.dispose()
        await disposeRemote()
        throw error
      }
      return async () => {
        await ui.dispose()
        await disposeRemote()
      }
    }

    return {
      inject: ['remote', 'slots', 'locale'],
      apply,
    }
  },
})
