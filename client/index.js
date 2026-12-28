/**
 * dsh-windows 设置页（浏览器半仓 · 手写客户端模块 · 免构建）。
 *
 * 形态与同机 dsh-napcat 的设置页一致：
 *   window.__ModuleLoader__.load({ id, factory })
 *   factory 里先 `var module = { exports: {} }; var exports = module.exports`，
 *   末尾 `exports.apply = apply; exports.inject = inject; return module.exports`。
 * 少了这两行 `var module/exports` 会在浏览器里抛 `ReferenceError: exports is not defined`。
 *
 * 读写配置走宿主已有的 settings Remote 域：
 *   describe() → 当前值 + revision
 *   update(ns, patch, revision) → 写 profile 的 cordis.patch.yml 并热重载
 *
 * 顶部 window 守卫：本文件是浏览器专属；被 Node 侧扫描/import 时安静退出。
 */

;(() => {
  const moduleLoader = typeof window === 'undefined' ? undefined : window.__ModuleLoader__

  if (moduleLoader !== undefined && moduleLoader !== null) {
    moduleLoader.load({
      id: 'dsh-windows',
      factory: (require) => {
        var module = { exports: {} }
        var exports = module.exports

        const react = require('react')

        /** 设置页字段（与 src/config.ts 的 Config 一一对应）。 */
        const FIELDS = [
          { section: '基础' },
          {
            key: 'enabled',
            label: '启用桌面陪伴插件（总开关；关闭后完全静默：不截屏、不听声音、不监听麦克风、不主动说话）',
            kind: 'boolean',
          },
          {
            key: 'voiceListenEnabled',
            label: '语音聆听（麦克风开关）',
            kind: 'boolean',
            requires: ['enabled'],
            hint: '独立于「主动发言」：开 = 后台采集麦克风、待机等唤醒词，唤醒后支持连续对话；关 = 完全不采集麦克风、不送 ASR、不响应语音，最省资源也最保护隐私。总开关关闭时自动不可用。',
          },
          {
            key: 'proactiveEnabled',
            label: '主动发言 / 后台陪看（开 = 后台截屏陪看 + 听电脑声音 + 值得时主动搭话；关 = 不后台看/听/不主动搭话）',
            kind: 'boolean',
            requires: ['enabled'],
            hint: '只在插件总开关开启时生效。开：后台定时截屏 + 系统声音回环（游戏/视频声），快速多模态模型同步理解「画面+声音」，值得就主动说话。关：不截屏、不听电脑声音、不主动说话；你说话仍可通过麦克风语音唤醒（实时看画面后回答）。总开关关闭时则全部停止。',
          },
          { section: '语音聆听与唤醒' },
          {
            key: 'voiceEnabled',
            label: '允许用 dsh-tts 朗读回复',
            kind: 'boolean',
            requires: ['enabled'],
          },
          {
            key: 'wakeWord',
            label: '语音唤醒词（默认「小鲸鱼」；逗号分隔多个别名；留空 = 任意语音直接当提问）',
            kind: 'text',
            requires: ['enabled', 'voiceListenEnabled'],
            placeholder: '小鲸鱼',
            hint: '待机时先叫唤醒词进入「已唤醒」状态，之后可以直接连续说话无需反复叫；说「关闭 / 退下 / 闭嘴 / 别说了 / 不用了 / 安静 / 拜拜」等简短退出词后回到待机，需要再次叫唤醒词。',
          },
          {
            key: 'voiceMinVoicedMs',
            label: '最短有效发声时长（毫秒，默认 250；过滤咳嗽/短噪声，减少无意义 ASR 调用；0 = 不限制）',
            kind: 'number',
            requires: ['enabled', 'voiceListenEnabled'],
          },
          {
            key: 'voiceAwakeTimeoutSeconds',
            label: '唤醒后无语音自动待机（秒，默认 60；0 = 不自动休眠）',
            kind: 'number',
            requires: ['enabled', 'voiceListenEnabled'],
          },
          { section: '快速陪看节奏' },
          {
            key: 'proactiveIntervalSeconds',
            label: '陪看采样间隔（秒，默认 12，范围 5~300）',
            kind: 'number',
            requires: ['enabled', 'proactiveEnabled'],
          },
          {
            key: 'screenMaxEdge',
            label: '观察截图最长边像素（默认 1280，范围 640~1920）',
            kind: 'number',
            requires: ['enabled'],
          },
          {
            key: 'sceneChangeIntervalSeconds',
            label: '画面明显变化/疑似切场景时的加速间隔（秒，默认 6）',
            kind: 'number',
            requires: ['enabled', 'proactiveEnabled'],
            hint: '用 8x8 灰度网格判断画面变化：变化大时下一次观察更快到来（仍受主动发言冷却与每小时上限约束）；静态画面会跳过模型调用。',
          },
          {
            key: 'minSpeakScore',
            label: '主动发言最低评分（0~100，默认 70）',
            kind: 'number',
            requires: ['enabled', 'proactiveEnabled'],
          },
          {
            key: 'minSpeakIntervalSeconds',
            label: '两次主动发言冷却（秒，默认 25）',
            kind: 'number',
            requires: ['enabled', 'proactiveEnabled'],
          },
          {
            key: 'maxSpeaksPerHour',
            label: '每小时最多主动发言次数（默认 12）',
            kind: 'number',
            requires: ['enabled', 'proactiveEnabled'],
          },
          {
            key: 'quietHours',
            label: '静默时段（如 00:00-08:00；留空 = 不限）',
            kind: 'text',
            requires: ['enabled', 'proactiveEnabled'],
            placeholder: '00:00-08:00',
          },
          { section: '陪看场景策略' },
          {
            key: 'watchScenes',
            label: '陪看场景（逗号分隔：video = 视频、game = 游戏、other = 其他；默认 video,game；留空 = 不陪看任何场景）',
            kind: 'text',
            requires: ['enabled', 'proactiveEnabled'],
            placeholder: 'video,game',
            hint: '默认只陪看视频和游戏，其它办公/聊天/开发/普通网页直接安静待机（不截图、不调模型、不记录、不发言）。',
          },
          {
            key: 'watchAllowProcesses',
            label: '额外允许观察的进程（逗号分隔，如 Weixin；命中后即使场景不在白名单也允许观察）',
            kind: 'text',
            requires: ['enabled', 'proactiveEnabled'],
            placeholder: 'Weixin',
          },
          {
            key: 'watchAllowTitles',
            label: '额外允许观察的窗口标题片段（逗号分隔）',
            kind: 'text',
            requires: ['enabled', 'proactiveEnabled'],
            placeholder: '哔哩哔哩',
          },
          { section: '模型与人设' },
          {
            key: 'companionProvider',
            label: '陪伴模型 provider（留空 = DSH 默认模型）',
            kind: 'text',
            requires: ['enabled'],
          },
          {
            key: 'companionModel',
            label: '陪伴模型 model（留空 = DSH 默认模型）',
            kind: 'text',
            requires: ['enabled'],
          },
          {
            key: 'persona',
            label: '陪伴人设（性格、说话风格和边界）',
            kind: 'text',
            requires: ['enabled'],
          },
          { section: '语音与记忆' },
          {
            key: 'voiceDevice',
            label: '麦克风设备名（留空自动枚举 DirectShow 设备并选第一个；需要固定设备时填写完整设备名，如「麦克风阵列 (Realtek(R) Audio)」）',
            kind: 'text',
            requires: ['enabled', 'voiceListenEnabled'],
          },
          {
            key: 'companionRoot',
            label: '陪伴事件记忆目录（留空 = ~/.dsh/dsh-windows）',
            kind: 'text',
            requires: ['enabled'],
          },
          {
            key: 'companionWorkspace',
            label: '语音陪伴会话挂载到哪个工作区（按标题查找；默认「电脑陪伴」）',
            kind: 'text',
            requires: ['enabled'],
            placeholder: '电脑陪伴',
          },
          { section: '隐私' },
          {
            key: 'allowProcesses',
            label: '允许主动观察的进程白名单（逗号分隔；留空 = 不限）',
            kind: 'text',
            requires: ['enabled', 'proactiveEnabled'],
            placeholder: 'wechat.exe, chrome.exe',
          },
          {
            key: 'blockedProcesses',
            label: '禁止观察的进程黑名单（逗号分隔）',
            kind: 'text',
            requires: ['enabled', 'proactiveEnabled'],
            placeholder: 'keepass.exe, 1password.exe, bitwarden.exe',
          },
        ]

        const NS = 'dsh-windows'
        /** 未写入配置时的默认值（与 src/config.ts DEFAULT_CONFIG 对齐；用于首次保存/禁用逻辑）。 */
        const DEFAULTS = { enabled: true, voiceListenEnabled: true, proactiveEnabled: false, voiceEnabled: true }
        const DEP_NAMES = { enabled: '总开关', voiceListenEnabled: '语音聆听', proactiveEnabled: '主动发言' }
        function isOn(draft, key) {
          const value = draft[key]
          if (value === undefined) return DEFAULTS[key] === true
          return value === true || value === 'true'
        }
        function fieldActive(field, draft) {
          return field.requires === undefined || field.requires.every(key => isOn(draft, key))
        }
        function missingDeps(field, draft) {
          return (field.requires || []).filter(key => !isOn(draft, key))
        }
        const style = {
          wrap: { display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '620px' },
          hint: { color: 'var(--dsw-alias-label-tertiary, #888)', fontSize: '12px', margin: 0, lineHeight: 1.6, whiteSpace: 'pre-wrap' },
          row: { display: 'flex', flexDirection: 'column', gap: '4px' },
          label: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #555)' },
          input: {
            font: 'inherit', fontSize: '13px', padding: '7px 9px', borderRadius: '6px',
            border: '1px solid var(--dsw-alias-border-l2, #d0d0d0)',
            background: 'var(--dsw-alias-bg-l1, #fff)', color: 'inherit', width: '100%', boxSizing: 'border-box',
          },
          checkRow: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' },
          bar: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
          btn: {
            font: 'inherit', fontSize: '13px', padding: '7px 14px', borderRadius: '6px', cursor: 'pointer',
            border: '1px solid var(--dsw-alias-border-l2, #d0d0d0)', background: 'transparent', color: 'inherit',
          },
          primary: {
            font: 'inherit', fontSize: '13px', padding: '7px 14px', borderRadius: '6px', cursor: 'pointer',
            border: '1px solid transparent', background: 'var(--dsw-alias-state-business-primary, #1677ff)', color: '#fff',
          },
          error: { color: 'var(--dsw-alias-state-error-primary, #d4380d)', fontSize: '12px', margin: 0, whiteSpace: 'pre-wrap' },
          ok: { color: 'var(--dsw-alias-state-success-primary, #389e0d)', fontSize: '12px', margin: 0 },
        }

        /** 解包 Remote 结果：{ ok, value } / { ok:false, error }。 */
        function unwrap(result) {
          if (result !== null && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'ok')) {
            if (result.ok !== true) {
              const code = result.error && result.error.code
              const message = result.error && result.error.message
              throw new Error((code ? code + ': ' : '') + (message || 'remote call failed'))
            }
            return result.value
          }
          return result
        }

        /** 取 Remote 门面（客户端服务名 `remote`）。 */
        function remoteOf(ctx) {
          try {
            const viaNamespace = ctx.remote && ctx.remote.settings
            if (viaNamespace && typeof viaNamespace.describe === 'function') return { settings: viaNamespace }
            const viaService = typeof ctx.get === 'function'
              ? (ctx.get('remote:settings') || ctx.get('remote.settings'))
              : undefined
            if (viaService && typeof viaService.describe === 'function') return { settings: viaService }
            return null
          } catch (error) {
            return null
          }
        }

        /**
         * describe 返回的 namespaces 里找本插件那一项。
         * 宿主给的是 ns（profile 条目 id），个别版本/门面可能用 id/namespace，
         * 这里按 ns → id → namespace 依次匹配，避免一种写法变了整页就读不到。
         */
        function namespaceOf(list) {
          return list.find(item => item !== null && typeof item === 'object'
            && (item.ns === NS || item.id === NS || item.namespace === NS))
        }

        function renderField(field, value, onChange, disabled = false, missingText = '') {
          const id = NS + '-' + field.key
          const hint = (field.hint || '') + (disabled && missingText !== '' ? (field.hint ? '\n' : '') + '需先开启：' + missingText : '')
          if (field.kind === 'boolean') {
            return react.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', opacity: disabled ? 0.5 : 1 }, key: field.key },
              react.createElement('div', { style: style.checkRow },
                react.createElement('input', {
                  id, type: 'checkbox', checked: Boolean(value),
                  disabled: Boolean(disabled),
                  onChange: (event) => onChange(field.key, event.target.checked),
                }),
                react.createElement('label', { htmlFor: id }, field.label)),
              hint === '' ? null : react.createElement('p', { style: style.hint }, hint))
          }
          let control
          if (field.kind === 'select') {
            control = react.createElement('select', {
              id, style: style.input,
              value: value == null ? '' : String(value),
              disabled: Boolean(disabled),
              onChange: (event) => onChange(field.key, event.target.value),
            }, (field.options || []).map(([optionValue, optionLabel]) =>
              react.createElement('option', { key: optionValue, value: optionValue }, optionLabel)))
          } else if (field.kind === 'number') {
            control = react.createElement('input', {
              id, type: 'number', style: style.input, value: value == null ? '' : String(value),
              disabled: Boolean(disabled),
              onChange: (event) => onChange(field.key, event.target.value === '' ? undefined : Number(event.target.value)),
            })
          } else {
            control = react.createElement('input', {
              id, type: 'text', style: style.input,
              placeholder: field.placeholder, value: value == null ? '' : String(value),
              disabled: Boolean(disabled),
              onChange: (event) => onChange(field.key, event.target.value),
            })
          }
          return react.createElement('div', { style: Object.assign({}, style.row, { opacity: disabled ? 0.5 : 1 }), key: field.key },
            react.createElement('label', { style: style.label, htmlFor: id }, field.label),
            control,
            hint === '' ? null : react.createElement('p', { style: style.hint }, hint))
        }

        /** 页面主体。 */
        function WindowsSettingsPage(props) {
          const ctx = props.ctx
          const [state, setState] = react.useState({ phase: 'loading' })
          const [draft, setDraft] = react.useState({})
          const [revision, setRevision] = react.useState(undefined)
          const [message, setMessage] = react.useState(undefined)
          const [writable, setWritable] = react.useState(true)

          const load = react.useCallback(async () => {
            const remote = remoteOf(ctx)
            if (remote === null) {
              setState({ phase: 'unsupported' })
              return
            }
            setState({ phase: 'loading' })
            try {
              const described = unwrap(await remote.settings.describe())
              const list = described && Array.isArray(described.namespaces) ? described.namespaces : []
              if (!Array.isArray(described && described.namespaces)) {
                throw new Error('describe 返回的形状不对：' + JSON.stringify(described).slice(0, 200))
              }
              setWritable(described.writable !== false)
              const row = namespaceOf(list)
              if (row === undefined) {
                setState({ phase: 'missing' })
                return
              }
              setDraft(Object.assign({}, DEFAULTS, row.value || {}))
              setRevision(row.revision)
              setState({ phase: 'ready' })
            } catch (error) {
              setState({ phase: 'error', error: String(error && error.message ? error.message : error) })
            }
          }, [ctx])

          react.useEffect(() => { void load() }, [load])

          const save = async () => {
            const remote = remoteOf(ctx)
            if (remote === null) return
            setMessage(undefined)
            try {
              // 保存前重读一次，拿最新 revision，避免用旧版本覆盖别人的修改。
              const described = unwrap(await remote.settings.describe())
              const list = described && Array.isArray(described.namespaces) ? described.namespaces : []
              if (!Array.isArray(described && described.namespaces)) {
                throw new Error('describe 返回的形状不对：' + JSON.stringify(described).slice(0, 200))
              }
              setWritable(described.writable !== false)
              const row = namespaceOf(list)
              const patch = {}
              for (const field of FIELDS) {
                if (field.section !== undefined) continue
                if (!Object.prototype.hasOwnProperty.call(draft, field.key)) continue
                patch[field.key] = draft[field.key]
              }
              await unwrap(await remote.settings.update(NS, patch, row ? row.revision : revision))
              setMessage({ ok: true, text: '已保存（写入 profile 的 cordis.patch.yml，插件会热重载）' })
              await load()
            } catch (error) {
              setMessage({ ok: false, text: '保存失败：' + String(error && error.message ? error.message : error) })
            }
          }

          if (state.phase === 'loading') return react.createElement('p', { style: style.hint }, '读取配置中…')

          if (state.phase === 'unsupported') {
            return react.createElement('div', { style: style.wrap },
              react.createElement('p', { style: style.hint }, '当前宿主没有暴露 settings Remote 域，无法在本页读写配置。可以手动在 profile 的 cordis.patch.yml 追加：'),
              react.createElement('pre', { style: style.hint },
                '- id: ' + NS + '\n  name: ' + NS + '\n  config:\n    proactiveEnabled: false\n    proactiveIntervalSeconds: 12\n    screenMaxEdge: 1280\n    sceneChangeIntervalSeconds: 6\n    minSpeakScore: 70\n    minSpeakIntervalSeconds: 25\n    maxSpeaksPerHour: 12\n    quietHours: \'00:00-08:00\''))
          }

          if (state.phase === 'missing') {
            return react.createElement('div', { style: style.wrap },
              react.createElement('p', { style: style.hint }, '宿主里没找到 ' + NS + ' 的配置条目。确认插件已安装并启用，再点重试。'),
              react.createElement('button', { style: style.btn, onClick: () => void load() }, '重试'))
          }

          if (state.phase === 'error') {
            return react.createElement('div', { style: style.wrap },
              react.createElement('p', { style: style.error }, '读取配置失败：' + state.error),
              react.createElement('button', { style: style.btn, onClick: () => void load() }, '重试'))
          }

          return react.createElement('div', { style: style.wrap },
            react.createElement('p', { style: style.hint },
              '保存后写入 profile 的 cordis.patch.yml 并热重载插件。'
              + (revision === undefined ? '' : ' 当前 revision：' + revision)
              + (writable ? '' : '（当前 profile 只读，保存会被拒绝）')),
            react.createElement('p', { style: style.hint },
              '当前逻辑：总开关 ' + (isOn(draft, 'enabled') ? '开' : '关')
              + ' · 麦克风聆听 ' + (isOn(draft, 'enabled') && isOn(draft, 'voiceListenEnabled') ? '开' : '关')
              + ' · 主动陪看 ' + (isOn(draft, 'enabled') && isOn(draft, 'proactiveEnabled') ? '开' : '关')
              + '（灰掉的选项需先开启对应上级开关；保存后生效）'),
            FIELDS.map((field) => {
              // 分组标题：只画一条分隔线 + 标题，不占配置项
              if (field.section !== undefined) {
                return react.createElement('div', {
                  key: 'section:' + field.section,
                  style: { marginTop: '18px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l1, #e5e5e5)' },
                },
                  react.createElement('div', {
                    style: { fontWeight: 600, fontSize: '13px', color: 'var(--dsw-alias-label-secondary, #555)' },
                  }, field.section))
              }
              const disabled = !fieldActive(field, draft)
              const missing = missingDeps(field, draft).map(key => DEP_NAMES[key] || key).join(' / ')
              return renderField(field, draft[field.key], (key, value) => {
                setDraft((previous) => {
                  const next = Object.assign({}, previous)
                  next[key] = value
                  return next
                })
              }, disabled, missing)
            }),
            react.createElement('div', { style: style.bar },
              react.createElement('button', { style: style.primary, onClick: () => void save() }, '保存'),
              react.createElement('button', { style: style.btn, onClick: () => void load() }, '重新读取'),
              message === undefined ? null
                : react.createElement('p', { style: message.ok ? style.ok : style.error }, message.text)))
        }

        // remote.settings = settings Remote 域（configEditor / ctx.settings 的浏览器半边）。
        const inject = ['slots', 'remote', 'remote.settings']

        /** 注册成「设置」页里的一个独立页面。 */
        function apply(ctx) {
          const Page = (props) => react.createElement(WindowsSettingsPage, Object.assign({}, props, { ctx: ctx }))
          // 等宿主声明出 settings.section 之后再注册；直接 register 会在槽不存在时抛错。
          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'windows',
            order: 70,
            label: () => '桌面陪伴',
          }, Page))
        }

        exports.apply = apply
        exports.inject = inject
        return module.exports
      },
    })
  }
})()
