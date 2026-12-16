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
            label: '启用桌面陪伴插件（总开关；关闭后不看、不说、不朗读）',
            kind: 'boolean',
          },
          {
            key: 'proactiveEnabled',
            label: '主动发言（默认关闭）',
            kind: 'boolean',
            hint: '关 = 保持静止：不后台截图、不调用模型、不主动说话，只有被问到时由 companion_look 看一帧再回应。开 = 按下面的间隔/评分/静默时段主动观察并发言。',
          },
          { section: '主动发言节奏' },
          {
            key: 'proactiveIntervalSeconds',
            label: '主动观察间隔（秒，默认 20，范围 5~300）',
            kind: 'number',
          },
          {
            key: 'minSpeakScore',
            label: '主动发言最低评分（0~100，默认 70）',
            kind: 'number',
          },
          {
            key: 'minSpeakIntervalSeconds',
            label: '两次主动发言最小间隔（秒，默认 60）',
            kind: 'number',
          },
          {
            key: 'maxSpeaksPerHour',
            label: '每小时最多主动发言次数（默认 12）',
            kind: 'number',
          },
          {
            key: 'quietHours',
            label: '静默时段（如 00:00-08:00；留空 = 不限）',
            kind: 'text',
            placeholder: '00:00-08:00',
          },
          { section: '模型与人设' },
          {
            key: 'companionProvider',
            label: '陪伴模型 provider（留空 = DSH 默认模型）',
            kind: 'text',
          },
          {
            key: 'companionModel',
            label: '陪伴模型 model（留空 = DSH 默认模型）',
            kind: 'text',
          },
          {
            key: 'persona',
            label: '陪伴人设（性格、说话风格和边界）',
            kind: 'text',
          },
          { section: '语音与记忆' },
          {
            key: 'voiceEnabled',
            label: '允许 dsh-tts 朗读回复（默认开）',
            kind: 'boolean',
          },
          {
            key: 'voiceListen',
            label: '语音对话监听（麦克风 VAD + ASR，默认关闭）',
            kind: 'boolean',
            hint: '开启后说话会唤醒隐藏的语音陪伴会话（windows-companion-voice），回复走 companion_emit → dsh-tts 朗读 + pet-whale 表情。',
          },
          {
            key: 'voiceDevice',
            label: '麦克风设备名（留空自动选）',
            kind: 'text',
          },
          {
            key: 'systemAudioListen',
            label: '听电脑/游戏声音（游戏/视频/电脑播放声，默认关闭）',
            kind: 'boolean',
            hint: '跟随主动发言开关：主动发言开启时后台持续采集，配合屏幕观察决定是否开口；主动发言关闭时完全不监听电脑声音（语音唤醒只实时看画面）。声音只作为滚动背景上下文，不再每段触发一次模型。',
          },
          {
            key: 'companionRoot',
            label: '陪伴事件记忆目录（留空 = ~/.dsh/dsh-windows）',
            kind: 'text',
          },
          {
            key: 'companionWorkspace',
            label: '语音陪伴会话挂载到哪个工作区（按标题查找；默认「电脑陪伴」）',
            kind: 'text',
            placeholder: '电脑陪伴',
          },
          { section: '隐私' },
          {
            key: 'allowProcesses',
            label: '允许主动观察的进程白名单（逗号分隔；留空 = 不限）',
            kind: 'text',
            placeholder: 'wechat.exe, chrome.exe',
          },
          {
            key: 'blockedProcesses',
            label: '禁止观察的进程黑名单（逗号分隔）',
            kind: 'text',
            placeholder: 'keepass.exe, 1password.exe, bitwarden.exe',
          },
        ]

        const NS = 'dsh-windows'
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
            const viaService = typeof ctx.get === 'function' ? ctx.get('remote.settings') : undefined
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

        function renderField(field, value, onChange) {
          const id = NS + '-' + field.key
          if (field.kind === 'boolean') {
            return react.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' }, key: field.key },
              react.createElement('div', { style: style.checkRow },
                react.createElement('input', {
                  id, type: 'checkbox', checked: Boolean(value),
                  onChange: (event) => onChange(field.key, event.target.checked),
                }),
                react.createElement('label', { htmlFor: id }, field.label)),
              field.hint === undefined ? null : react.createElement('p', { style: style.hint }, field.hint))
          }
          let control
          if (field.kind === 'select') {
            control = react.createElement('select', {
              id, style: style.input,
              value: value == null ? '' : String(value),
              onChange: (event) => onChange(field.key, event.target.value),
            }, (field.options || []).map(([optionValue, optionLabel]) =>
              react.createElement('option', { key: optionValue, value: optionValue }, optionLabel)))
          } else if (field.kind === 'number') {
            control = react.createElement('input', {
              id, type: 'number', style: style.input, value: value == null ? '' : String(value),
              onChange: (event) => onChange(field.key, event.target.value === '' ? undefined : Number(event.target.value)),
            })
          } else {
            control = react.createElement('input', {
              id, type: 'text', style: style.input,
              placeholder: field.placeholder, value: value == null ? '' : String(value),
              onChange: (event) => onChange(field.key, event.target.value),
            })
          }
          return react.createElement('div', { style: style.row, key: field.key },
            react.createElement('label', { style: style.label, htmlFor: id }, field.label),
            control,
            field.hint === undefined ? null : react.createElement('p', { style: style.hint }, field.hint))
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
              setDraft(Object.assign({}, row.value || {}))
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
                '- id: ' + NS + '\n  name: ' + NS + '\n  config:\n    enabled: true\n    proactiveEnabled: false\n    proactiveIntervalSeconds: 20\n    minSpeakIntervalSeconds: 60\n    maxSpeaksPerHour: 12\n    quietHours: \'00:00-08:00\'\n    voiceEnabled: true\n    voiceListen: false\n    systemAudioListen: false'))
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
              return renderField(field, draft[field.key], (key, value) => {
                setDraft((previous) => {
                  const next = Object.assign({}, previous)
                  next[key] = value
                  return next
                })
              })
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
