/**
 * dsh-reavideo —— 客户端那一半。
 *
 * 三件事：
 *   ① 注册一个右侧栏 tab 类型（kind: `reavideo`），入口放在「更多工具」；
 *   ② 打开时把真正的页面交给宿主自带的 `browser` 页签（桌面走 webview，
 *      网页走宿主维护的 iframe），本插件只负责算出上游绝对地址；
 *   ③ 设置页加一张「rea-video」卡片，改地址/开关代理/重新探测。
 *
 * 格式：`__ModuleLoader__` 懒 CJS（与 DSH 内置客户端插件产物一致），
 * **不需要构建步骤**，改完这个文件重启或热替换即可。零依赖，只用 `react`。
 *
 * 数据全部走本插件已有的宿主路由，不新增接口：
 *   GET    /dsh-reavideo/config.json   → 生效配置 + 前缀
 *   POST   /dsh-reavideo/config.json   → 写 upstream / label / initialPath / proxy
 *   DELETE /dsh-reavideo/config.json   → 恢复默认
 *   GET    /dsh-reavideo/probe         → 探测上游
 *   *      /dsh-reavideo/upstream/*    → 反向代理
 */
window.__ModuleLoader__.load({
  id: 'dsh-reavideo',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var h = React.createElement

    // 排查标记：页面里 `window.__DSH_REAVIDEO_CLIENT__` 应为 'v1'。
    window.__DSH_REAVIDEO_CLIENT__ = 'v1'

    var KIND = 'reavideo'
    var ID = 'dsh-reavideo'
    var CONFIG_URL = '/dsh-reavideo/config.json'
    var PROBE_URL = '/dsh-reavideo/probe'

    /** 语义色 token，亮/暗主题自动适配。 */
    var C = {
      label: 'var(--dsw-alias-label-primary)',
      dim: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      borderStrong: 'var(--dsw-alias-border-l2)',
      layer: 'var(--dsw-alias-bg-layer-1)',
      brand: 'var(--dsw-alias-brand-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
    }

    var S = {
      card: {
        border: '1px solid ' + C.border,
        borderRadius: '12px',
        background: C.layer,
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      },
      title: { fontSize: '13px', fontWeight: 600, color: C.label },
      row: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      name: { fontSize: '12.5px', color: C.label, flex: '0 0 auto', minWidth: '72px' },
      note: { fontSize: '11.5px', color: C.dim, flex: '1 1 100%', lineHeight: 1.6, overflowWrap: 'anywhere' },
      input: {
        flex: '1 1 200px',
        minWidth: 0,
        fontSize: '12.5px',
        padding: '5px 9px',
        borderRadius: '7px',
        border: '1px solid ' + C.borderStrong,
        background: 'transparent',
        color: C.label,
        fontFamily: 'inherit',
      },
      button: {
        fontSize: '12px',
        padding: '5px 11px',
        borderRadius: '7px',
        border: '1px solid ' + C.borderStrong,
        background: 'transparent',
        color: C.label,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      buttonOn: {
        fontSize: '12px',
        padding: '5px 11px',
        borderRadius: '7px',
        border: '1px solid ' + C.brand,
        background: 'color-mix(in srgb, ' + C.brand + ' 18%, transparent)',
        color: C.label,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      frameWrap: { width: '100%', height: '100%', position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0 },
      overlay: {
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '10px',
        padding: '24px',
        textAlign: 'center',
        background: C.layer,
        color: C.label,
        fontSize: '12.5px',
        lineHeight: 1.7,
      },
    }

    /** apply 时存下来的 ctx，供设置卡片里的按钮使用。 */
    var ctxRef = { current: null }

    /**
     * 宿主的基础组件库；拿不到就退回纯按钮，不让装饰性依赖拖垮插件。
     */
    var primitives = null
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    } catch (error) {
      primitives = null
    }
    var MenuRow = primitives !== null && typeof primitives.MenuItemButton === 'function'
      ? primitives.MenuItemButton
      : null

    /** 「更多工具」菜单用的立方体占位图标。 */
    function CubeGlyph(props) {
      var size = typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M8 1.8 14 5v6l-6 3.2L2 11V5z' }),
        h('path', { d: 'M2 5l6 3.2L14 5' }),
        h('path', { d: 'M8 8.2v6' }),
      )
    }

    /**
     * 打开 rea-video。
     *
     * 当前显示的是引导页时原位替换它，和宿主卡片的行为一致。
     */
    function openReavideo() {
      var ctx = ctxRef.current
      if (ctx === null || ctx.sidebarRight === undefined || ctx.sidebarRight === null) return
      var active
      try {
        active = ctx.sidebarRight.active()
      } catch (error) {
        active = undefined
      }
      try {
        if (active !== undefined && active !== null && active.kind === 'guide') {
          ctx.sidebarRight.openTab(KIND, { replaceTab: active.id })
          return
        }
        ctx.sidebarRight.openTab(KIND)
      } catch (error) {
        // 没有已挂载的会话面时 openTab 会抛；不该冒泡到菜单。
      }
    }

    /** 「更多工具」行：英文名后面跟灰色中文备注。 */
    function moreMenuLabel(name, remark) {
      return h(
        'span',
        { style: { display: 'inline-flex', alignItems: 'baseline', gap: '6px', minWidth: 0 } },
        name,
        h(
          'span',
          {
            style: {
              color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, #8b8b8b))',
              fontSize: '12px',
              fontWeight: 400,
              opacity: 0.88,
            },
          },
          remark,
        ),
      )
    }

    /** 「更多工具」菜单里的一行；点了先关菜单再动作。 */
    function ReavideoMoreRow(props) {
      var onDismiss = typeof props.onDismiss === 'function' ? props.onDismiss : function () {}
      var icon = h(CubeGlyph, { size: 16 })
      if (MenuRow !== null) {
        return h(
          MenuRow,
          {
            icon: icon,
            onSelect: function () {
              onDismiss()
              openReavideo()
            },
          },
          moreMenuLabel('rea-video', '视频拆片 CLI'),
        )
      }
      return h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          style: {
            display: 'flex', alignItems: 'center', gap: '8px', width: '100%',
            minHeight: '32px', padding: '0 10px', border: '0', borderRadius: '8px',
            background: 'transparent', color: 'var(--dsw-alias-label-primary, inherit)',
            font: 'inherit', fontSize: '13px', textAlign: 'left', cursor: 'pointer',
          },
          onClick: function () {
            onDismiss()
            openReavideo()
          },
        },
        icon,
        moreMenuLabel('rea-video', '视频拆片 CLI'),
      )
    }

    /** 读 JSON；失败回 null，界面自己显示错误。 */
    function readJson(url, init) {
      return fetch(url, init || { cache: 'no-store' })
        .then(function (response) {
          return response.ok ? response.json() : null
        })
        .catch(function () {
          return null
        })
    }

    /** 把配置拼成要交给 browser 页签的地址。永远直连上游，绝不走同源代理。 */
    function embedUrl(config) {
      if (config === null || config === undefined) return null
      var path = typeof config.initialPath === 'string' && config.initialPath !== '' ? config.initialPath : '/'
      if (path.charAt(0) !== '/') path = '/' + path
      // 必须给宿主的 browser 页签一个**绝对、跨源**地址：
      // 1) 不带协议头时 parseBrowserAddress 一律按 https:// 补全，
      //    相对路径会变成 https://dsh-reavideo/upstream/；
      // 2) 同源地址（代理前缀 /dsh-reavideo/upstream）会被直接拒绝
      //    （reason: application-origin）。
      // 所以侧栏永远打开 upstream（默认 https://github.com/JuneYaooo/rea-video/），
      // 哪怕设置里把 proxy 打开了也不把代理 URL 交给 browser。
      var base = typeof config.upstream === 'string' ? config.upstream.replace(/\/+$/, '') : ''
      if (base === '') return null
      return base + path
    }

    /**
     * tab 正文：**不自绘 iframe**，改为打开宿主自带的 `browser` 页签。
     *
     * 为什么这么做（踩过的坑）：DSH 桌面壳的页面来自 `dsh-app://` 自定义协议，
     * 自己写 iframe 时相对路径不会命中宿主的 HTTP 路由，插件路由在壳里是 404；
     * 而宿主的 `browser` 页签已经处理好了这件事——桌面端走 Electron `<webview>`，
     * 网页端走宿主维护的 sandboxed iframe，主题、历史、Cookie、保活都归它管。
     *
     * 本 tab 因此只做一件事：算出要打开的地址，然后让位给 browser 页签。
     */
    function ReavideoBody(props) {
      var useTabInfo = props.useTabInfo
      var tabInfo = useTabInfo()
      var tab = tabInfo.tab

      var configState = React.useState(null)
      var config = configState[0]
      var setConfig = configState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var openedState = React.useState(false)
      var opened = openedState[0]
      var setOpened = openedState[1]

      React.useEffect(function () {
        var cancelled = false
        readJson(CONFIG_URL).then(function (payload) {
          if (cancelled) return
          if (payload === null) {
            setError('读不到插件配置（宿主路由没应答）。')
            return
          }
          setError('')
          setConfig(payload)
        })
        return function () {
          cancelled = true
        }
      }, [])

      // 打开真正的浏览器页签，然后关掉自己（让位，不留一个空壳 tab）。
      React.useEffect(
        function () {
          if (config === null || opened || tab === undefined) return
          var url = embedUrl(config)
          var params = tab.navigation === undefined ? undefined : tab.navigation.params
          if (params !== undefined && params !== null && typeof params.path === 'string') {
            var overridePath = params.path.charAt(0) === '/' ? params.path : '/' + params.path
            url = embedUrl(Object.assign({}, config, { initialPath: overridePath }))
          }
          if (url === null) {
            setError('还没有可用的 rea-video 地址。')
            return
          }
          setOpened(true)
          try {
            tab.actions.openTab('browser', { params: { url: url }, replaceTab: true })
          } catch (e) {
            setError('打开失败：' + String(e))
            setOpened(false)
          }
        },
        [config === null ? null : config.upstream, tab === undefined ? null : tab.id, opened],
      )

      var label = config === null ? 'rea-video' : config.label || 'rea-video'
      if (error !== '') {
        return h(
          'div',
          { style: S.frameWrap },
          h(
            'div',
            { style: S.overlay },
            h('div', null, error),
            h('div', { style: { color: C.dim, fontSize: '11.5px' } }, '打开 设置 → rea-video 检查地址。'),
          ),
        )
      }
      return h(
        'div',
        { style: S.frameWrap },
        h('div', { style: S.overlay }, h('div', null, '正在打开 ' + label + '…')),
      )
    }

    /**
     * 设置页卡片：地址、代理开关、探测、恢复默认。
     */
    function SettingsPage() {
      var configState = React.useState(null)
      var config = configState[0]
      var setConfig = configState[1]
      var draftState = React.useState('')
      var draft = draftState[0]
      var setDraft = draftState[1]
      var statusState = React.useState('')
      var status = statusState[0]
      var setStatus = statusState[1]
      var toneState = React.useState('')
      var tone = toneState[0]
      var setTone = toneState[1]
      var busyState = React.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]

      var load = React.useCallback(function () {
        return readJson(CONFIG_URL).then(function (payload) {
          if (payload === null) {
            setStatus('读不到插件配置（宿主路由没应答）。')
            setTone('warn')
            return
          }
          setConfig(payload)
          setDraft(payload.upstream || '')
        })
      }, [])

      React.useEffect(function () {
        load()
      }, [load])

      var save = React.useCallback(
        function (patch) {
          setBusy(true)
          setStatus('保存中…')
          setTone('')
          return readJson(CONFIG_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          })
            .then(function (payload) {
              setBusy(false)
              if (payload === null || payload.ok !== true) {
                setStatus((payload && payload.error) || '保存失败。')
                setTone('warn')
                return
              }
              setConfig(payload)
              setDraft(payload.upstream || '')
              setStatus('已保存到 ' + (payload.wrote || payload.configFile || '配置文件'))
              setTone('ok')
            })
            .catch(function (error) {
              setBusy(false)
              setStatus('保存失败：' + String(error))
              setTone('warn')
            })
        },
        [],
      )

      var doProbe = React.useCallback(function () {
        setBusy(true)
        setStatus('探测中…')
        setTone('')
        readJson(PROBE_URL)
          .then(function (payload) {
            setBusy(false)
            if (payload === null || payload.probe === undefined) {
              setStatus('探测没有拿到结果。')
              setTone('warn')
              return
            }
            var p = payload.probe
            if (p.ok === true) {
              setStatus('可达：HTTP ' + p.status + ' · ' + p.ms + 'ms → ' + p.upstream)
              setTone('ok')
            } else {
              setStatus('不可达：' + (p.detail || 'unknown') + ' · ' + p.ms + 'ms → ' + p.upstream)
              setTone('warn')
            }
          })
          .catch(function (error) {
            setBusy(false)
            setStatus('探测失败：' + String(error))
            setTone('warn')
          })
      }, [])

      var openInSidebar = React.useCallback(function () {
        var url = embedUrl(config)
        if (url === null) {
          setStatus('还没有可用的地址。')
          setTone('warn')
          return
        }
        try {
          ctxRef.current.sidebarRight.openTab('browser', { params: { url: url } })
          setStatus('已在侧栏浏览器打开：' + url)
          setTone('ok')
        } catch (error) {
          setStatus('打开失败：' + String(error))
          setTone('warn')
        }
      }, [config])

      var restore = React.useCallback(function () {
        setBusy(true)
        setStatus('恢复默认中…')
        readJson(CONFIG_URL, { method: 'DELETE' })
          .then(function (payload) {
            setBusy(false)
            if (payload === null || payload.ok !== true) {
              setStatus((payload && payload.error) || '恢复默认失败。')
              setTone('warn')
              return
            }
            setConfig(payload)
            setDraft(payload.upstream || '')
            setStatus('已恢复默认（用户配置文件已删除）。')
            setTone('ok')
          })
          .catch(function (error) {
            setBusy(false)
            setStatus('恢复默认失败：' + String(error))
            setTone('warn')
          })
      }, [])

      if (config === null) {
        return h('div', { style: S.card }, h('div', { style: S.title }, 'rea-video'), h('div', { style: S.note }, '正在加载…'))
      }

      return h(
        React.Fragment,
        null,
        h(
          'div',
          { style: S.card },
          h('div', { style: S.title }, 'rea-video 服务'),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.name }, '地址'),
            h('input', {
              style: S.input,
              value: draft,
              placeholder: 'https://github.com/JuneYaooo/rea-video',
              spellCheck: false,
              onChange: function (event) {
                setDraft(event.target.value)
              },
              onKeyDown: function (event) {
                if (event.key === 'Enter') save({ upstream: draft })
              },
            }),
            h(
              'button',
              {
                style: busy ? S.button : S.button,
                disabled: busy,
                onClick: function () {
                  save({ upstream: draft })
                },
              },
              '保存',
            ),
            h(
              'button',
              {
                style: S.button,
                disabled: busy,
                onClick: doProbe,
              },
              '重新探测',
            ),
            h(
              'button',
              {
                style: S.buttonOn,
                onClick: openInSidebar,
              },
              '在侧栏打开',
            ),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.name }, '同源代理'),
            h(
              'button',
              {
                style: config.proxy === true ? S.buttonOn : S.button,
                disabled: busy,
                onClick: function () {
                  save({ proxy: config.proxy !== true })
                },
              },
              config.proxy === true ? '已开启 · 点此关闭' : '已关闭 · 点此开启',
            ),
            h(
              'span',
              { style: { fontSize: '11px', color: C.dim } },
              '侧栏浏览器会拒绝同源地址，保持关闭。直连上游即可。',
            ),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.name }, '打开路径'),
            h('input', {
              style: S.input,
              value: config.initialPath || '/',
              spellCheck: false,
              onChange: function (event) {
                save({ initialPath: event.target.value })
              },
            }),
            h(
              'button',
              { style: S.button, disabled: busy, onClick: restore },
              '恢复默认',
            ),
          ),
          status === ''
            ? null
            : h(
                'div',
                {
                  style: {
                    fontSize: '11.5px',
                    lineHeight: 1.6,
                    color: tone === 'warn' ? C.warn : tone === 'ok' ? C.ok : C.dim,
                    overflowWrap: 'anywhere',
                  },
                },
                status,
              ),
          h(
            'div',
            { style: S.note },
            '侧栏嵌入地址：' + (config.upstream || '') + (config.initialPath || '/'),
          ),
        ),
        h(
          'div',
          { style: S.card },
          h('div', { style: S.title }, '配置文件'),
          h('div', { style: S.note }, config.configFile || '(默认值，没有用户配置文件)'),
          h(
            'div',
            { style: S.note },
            '来源：' + ((config.sources || []).length === 0 ? '内置默认值' : (config.sources || []).join(' → ')),
          ),
          (config.warnings || []).length === 0
            ? null
            : h('div', { style: { ...S.note, color: C.warn } }, (config.warnings || []).join(' / ')),
        ),
      )
    }

    /**
     * 注册。
     *
     * 顺序很重要：先声明 tab 类型（静态面），再注册正文与标题（keyed slot）。
     * 两处都放在 `ctx.effect` 里，与插件同生共死。
     */
    function apply(ctx) {
      window.__DSH_REAVIDEO_APPLY__ = true
      ctxRef.current = ctx

      // ① tab 类型：一个页类型，不需要 patterns（按 kind 打开）。
      ctx.effect(function () {
        return ctx.sidebarRightTabs.register({
          id: ID,
          kind: KIND,
          priority: 'extension',
          title: function () {
            return 'rea-video'
          },
        })
      }, 'dsh-reavideo.type')

      // ② 正文：按定义 id 派发。
      ctx.effect(function () {
        return ctx.slots.inject('sidebar.right.pane.tab', function () {
          return ctx.slots.register(
            {
              name: 'sidebar.right.pane.tab',
              key: ID,
            },
            ReavideoBody,
          )
        })
      }, 'dsh-reavideo.body')

      // ③ 标题：实时读配置里的 label，改了立刻生效。
      ctx.effect(function () {
        return ctx.slots.inject('sidebar.right.pane.tab.title', function () {
          return ctx.slots.register(
            {
              name: 'sidebar.right.pane.tab.title',
              key: ID,
            },
            function ReavideoTitle() {
              var state = React.useState(null)
              var label = state[0]
              var setLabel = state[1]
              React.useEffect(function () {
                var cancelled = false
                readJson(CONFIG_URL).then(function (payload) {
                  if (cancelled || payload === null) return
                  setLabel(payload.label || 'rea-video')
                })
                return function () {
                  cancelled = true
                }
              }, [])
              return h('span', null, label || 'rea-video')
            },
          )
        })
      }, 'dsh-reavideo.title')

      // ④ 「更多工具」菜单行（不在引导页顶层放卡片）。
      ctx.effect(function () {
        return ctx.slots.inject('sidebar.right.tab.guide.actions', function () {
          return ctx.slots.register(
            {
              name: 'sidebar.right.tab.guide.actions',
              id: 'dsh-reavideo',
              order: 16,
            },
            ReavideoMoreRow,
          )
        })
      }, 'dsh-reavideo.more')

      // ⑤ 设置卡片。
      ctx.effect(function () {
        return ctx.slots.inject('settings.section', function () {
          return ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-reavideo',
              order: 47,
              label: function () {
                return 'rea-video'
              },
            },
            SettingsPage,
          )
        })
      }, 'dsh-reavideo.settings')
    }

    exports.apply = apply
    exports.inject = ['slots', 'sidebarRightTabs', 'sidebarRight']
    return module.exports
  },
})
