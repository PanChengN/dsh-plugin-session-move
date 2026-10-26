/**
 * Client half: two slot contributions.
 *
 *   sidebar.workspaces.session.menu.item   one "移动到工作区…" row in a Session's
 *                                          "..." menu (order 350, between Fork and
 *                                          Archive)
 *   shell.overlay                          the frame-level dialog that asks for
 *                                          the target workspace and calls the
 *                                          Host endpoint
 *
 * The dialog lives in `shell.overlay` because the menu row unmounts with the
 * menu; both contributions share module-level observables, which the slot
 * `inject` face exposes to the components as `useMoveRequest` / `useMessages`.
 *
 * The dialog layout and colours are inline styles with token fallbacks, so a
 * stale or absent stylesheet cannot break it; only focus rings and the menu row
 * use stylesheet rules. No Harness client package is imported.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-bundle-session-move',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useEffect = React.useEffect
    const useRef = React.useRef
    const useState = React.useState

    const MENU_SLOT = 'sidebar.workspaces.session.menu.item'
    const OVERLAY_SLOT = 'shell.overlay'
    const ENDPOINT = '/api/dsh-session-move'
    const STYLE_ID = 'dsh-session-move-style'

    const DICTS = {
      zh: {
        menuMove: '移动到工作区…',
        dialogTitle: '移动到工作区',
        dialogDesc: '把「{title}」归到另一个工作区。',
        fieldLabel: '目标工作区',
        current: '当前',
        empty: '没有其他工作区。请先在侧栏添加一个工作区。',
        hint: '运行中的对话需等这一轮结束',
        cancel: '取消',
        confirm: '移动',
        moving: '移动中…',
        close: '关闭',
        errorOpen: '这个对话正在当前窗口中打开。请先切换到其他对话，再回来移动它。',
        errorActive: '这个对话还在运行（或等待回答）。等这一轮结束再移动。',
        errorWriter: '这个打开的对话没有可写的会话日志句柄，暂时无法安全迁移。',
        errorNotFound: '找不到这个对话的会话记录。',
        errorWorkspace: '找不到目标工作区，它可能已被删除。',
        errorMissingDir: '目标工作区的目录已不存在，请先恢复该目录。',
        errorLog: '找不到这个对话在磁盘上的会话日志。',
        errorTargetExists: '目标位置已存在同名会话目录，未做任何改动。',
        errorGeneric: '移动失败：{message}',
      },
      en: {
        menuMove: 'Move to workspace…',
        dialogTitle: 'Move to workspace',
        dialogDesc: 'Group “{title}” under another workspace.',
        fieldLabel: 'Target workspace',
        current: 'Current',
        empty: 'No other workspaces. Add one in the sidebar first.',
        hint: 'A running conversation moves once its turn ends',
        cancel: 'Cancel',
        confirm: 'Move',
        moving: 'Moving…',
        close: 'Close',
        errorOpen: 'This conversation is open in this window. Switch to another conversation, then try again.',
        errorActive: 'This conversation is still working (or waiting for an answer). Move it once the turn ends.',
        errorWriter: 'This open conversation has no writable session-log handle, so it cannot be relocated safely.',
        errorNotFound: 'No stored conversation was found for this row.',
        errorWorkspace: 'The target workspace no longer exists.',
        errorMissingDir: 'The target workspace directory is missing. Restore it first.',
        errorLog: 'The stored session log for this conversation could not be located.',
        errorTargetExists: 'A session directory already exists at the destination; nothing was changed.',
        errorGeneric: 'Move failed: {message}',
      },
    }

    // Theme values, with fallbacks so a missing variable never blanks the UI.
    const T = {
      mask: 'var(--dsw-alias-bg-mask-drop, rgba(16, 16, 22, 0.38))',
      card: 'var(--dsw-alias-bg-overlay, #ffffff)',
      border: 'var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.14))',
      label: 'var(--dsw-alias-label-primary, #17171c)',
      secondary: 'var(--dsw-alias-label-secondary, #6b6b76)',
      tertiary: 'var(--dsw-alias-label-tertiary, #9a9aa4)',
      brand: 'var(--dsw-alias-brand-primary, #17171c)',
      onBrand: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05))',
      layer2: 'var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.04))',
      error: 'var(--dsw-alias-state-error-primary, #d92d20)',
      radius: 'var(--dsw-radius-lg, 16px)',
      radiusSm: 'var(--dsw-radius-md, 8px)',
      shadow: 'var(--dsw-elevation-prominent, 0 10px 32px rgba(0, 0, 0, 0.18))',
    }

    const S = {
      overlay: {
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        pointerEvents: 'auto',
        backgroundColor: T.mask,
      },
      card: {
        boxSizing: 'border-box',
        width: 'min(432px, 100%)',
        maxHeight: 'min(78vh, 620px)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        borderRadius: T.radius,
        border: `0.5px solid ${T.border}`,
        background: T.card,
        boxShadow: T.shadow,
        color: T.label,
        fontSize: 13,
        lineHeight: '20px',
        direction: 'ltr',
        textAlign: 'start',
      },
      header: { display: 'flex', flexDirection: 'column', gap: 4, padding: '20px 20px 10px' },
      title: { margin: 0, fontSize: 16, lineHeight: '24px', fontWeight: 600, textAlign: 'start' },
      desc: { margin: 0, color: T.secondary, fontSize: 13, lineHeight: '20px', textAlign: 'start' },
      meta: { margin: 0, color: T.tertiary, fontSize: 12, lineHeight: '18px' },
      list: {
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        margin: 0,
        padding: '0 12px',
        minHeight: 0,
        overflowY: 'auto',
        listStyle: 'none',
      },
      row: { margin: 0, padding: 0 },
      option: {
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        padding: '9px 10px',
        border: '1px solid transparent',
        borderRadius: T.radiusSm,
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        textAlign: 'start',
        cursor: 'pointer',
      },
      optionSelected: { borderColor: T.brand, background: T.hover },
      optionBody: { display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 auto', minWidth: 0 },
      optionTitle: {
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontWeight: 500,
        fontSize: 13,
        lineHeight: '18px',
      },
      optionPath: {
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        color: T.tertiary,
        fontSize: 12,
        lineHeight: '16px',
      },
      check: { flex: 'none', color: T.brand, fontSize: 13, lineHeight: '20px' },
      empty: { margin: 0, padding: '10px 8px 18px', color: T.secondary },
      error: {
        margin: '8px 20px 0',
        padding: '8px 10px',
        borderRadius: T.radiusSm,
        color: T.error,
        background: T.layer2,
        fontSize: 12,
        lineHeight: '18px',
      },
      footer: { display: 'flex', alignItems: 'center', gap: 8, padding: '16px 20px 20px' },
      hint: { marginRight: 'auto', color: T.tertiary, fontSize: 12, lineHeight: '16px', maxWidth: 150 },
      button: {
        boxSizing: 'border-box',
        height: 32,
        padding: '0 14px',
        borderRadius: T.radiusSm,
        border: `0.5px solid ${T.border}`,
        background: 'transparent',
        color: T.label,
        font: 'inherit',
        fontSize: 13,
        cursor: 'pointer',
      },
      buttonPrimary: {
        border: '1px solid transparent',
        background: T.brand,
        color: T.onBrand,
        fontWeight: 500,
      },
      buttonInline: { display: 'inline-flex', alignItems: 'center', gap: 6 },
    }

    /** Focus rings only; every other rule is inline so it cannot go stale. */
    const FOCUS_CSS = [
      '.dsh-sm-opt:focus-visible,.dsh-sm-btn:focus-visible{',
      'outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#4c6fff));',
      'outline-offset:1px}',
    ].join('')

    // ------------------------------------------------------------ observables

    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot() {
          return value
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        set(next) {
          if (Object.is(next, value)) return
          value = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    /** Locale snapshot -> dictionary, subscribed for live language switches. */
    function createMessages(ctx) {
      const pick = () => {
        let id = 'zh'
        try {
          const snapshot = ctx.locale.getSnapshot()
          if (snapshot !== null && snapshot !== undefined && typeof snapshot.id === 'string') id = snapshot.id
        } catch {
          id = 'zh'
        }
        return String(id).toLowerCase().startsWith('en') ? DICTS.en : DICTS.zh
      }
      const store = createStore(pick())
      let dispose = () => {}
      try {
        ctx.locale.register('session-move', DICTS)
        dispose = ctx.locale.subscribe(() => store.set(pick()))
      } catch {
        dispose = () => {}
      }
      return { store, dispose }
    }

    /** One pending dialog request; a new request always remounts the form. */
    const moveRequest = createStore(null)
    let requestSerial = 0

    function requestMove(sessionId, displayTitle) {
      requestSerial += 1
      moveRequest.set({ sessionId, displayTitle, nonce: requestSerial })
    }

    function settleMove() {
      moveRequest.set(null)
    }

    // --------------------------------------------------------------- helpers

    function format(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (match, name) =>
        name in params ? String(params[name]) : match,
      )
    }

    function baseName(path) {
      const trimmed = String(path).replace(/[/\\]+$/, '')
      const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
      return cut >= 0 ? trimmed.slice(cut + 1) : trimmed
    }

    function errorText(messages, code, fallback) {
      switch (code) {
        case 'session/open':
          return messages.errorOpen
        case 'session/active':
        case 'session/activity-unknown':
          return messages.errorActive
        case 'session/writer-unavailable':
          return messages.errorWriter
        case 'session/not-found':
          return messages.errorNotFound
        case 'workspace/not-found':
          return messages.errorWorkspace
        case 'workspace/missing-dir':
          return messages.errorMissingDir
        case 'session/log-not-found':
          return messages.errorLog
        case 'session/target-exists':
          return messages.errorTargetExists
        default:
          return format(messages.errorGeneric, { message: fallback })
      }
    }

    async function moveTo(sessionId, workspaceId) {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ sessionId, workspaceId }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || payload === null || payload.ok !== true) {
        const error = new Error((payload && payload.message) || `HTTP ${response.status}`)
        error.code = payload && payload.code
        throw error
      }
      return payload
    }

    // ----------------------------------------------------------------- icons

    function MoveIcon({ size = 14 }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          'aria-hidden': 'true',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
        h('path', { d: 'M2.2 4.6c0-.5.4-.9.9-.9h2.4l1.1 1.3h4.3c.5 0 .9.4.9.9v5c0 .5-.4.9-.9.9H3.1c-.5 0-.9-.4-.9-.9z' }),
        h('path', { d: 'M6 8.1h4.6' }),
        h('path', { d: 'M9.2 6.7 10.6 8.1l-1.4 1.4' }),
      )
    }

    // ------------------------------------------------------------- menu row

    function MoveMenuItem(props) {
      const messages = props.useMessages((value) => value)
      const useMenuOpenState = props.useMenuOpenState
      const closeMenu = typeof useMenuOpenState === 'function' ? useMenuOpenState()[1] : () => {}
      return h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'dsh-sm-menuItem',
          onClick: () => {
            closeMenu(false)
            props.requestMove(props.sessionId, props.displayTitle)
          },
        },
        h('span', { className: 'dsh-sm-menuIcon' }, h(MoveIcon, { size: 14 })),
        h('span', { className: 'dsh-sm-menuLabel' }, messages.menuMove),
      )
    }

    // ---------------------------------------------------------------- dialog

    function MoveDialog(props) {
      const request = props.useMoveRequest((value) => value)
      if (request === null) return null
      return h(MoveForm, {
        key: `${request.sessionId}:${request.nonce}`,
        request,
        useMessages: props.useMessages,
        useWorkspaces: props.useWorkspaces,
        settleMove: props.settleMove,
      })
    }

    function MoveForm({ request, useMessages, useWorkspaces, settleMove }) {
      const messages = useMessages((value) => value)
      const items = useWorkspaces((state) => state.items) ?? []
      const current = items.find(
        (workspace) => Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(request.sessionId),
      )
      const targets = items.filter((workspace) => current === undefined || workspace.workspaceId !== current.workspaceId)
      const [selectedId, setSelectedId] = useState(null)
      const [hoveredId, setHoveredId] = useState(null)
      const [hoveredButton, setHoveredButton] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const firstRef = useRef(null)

      useEffect(() => {
        if (selectedId !== null) return
        if (targets.length > 0) setSelectedId(targets[0].workspaceId)
      }, [selectedId, targets])

      useEffect(() => {
        if (firstRef.current !== null) firstRef.current.focus()
      }, [targets.length])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          if (!busy) settleMove()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [busy, settleMove])

      const close = () => {
        if (busy) return
        settleMove()
      }

      const submit = () => {
        if (busy || selectedId === null) return
        setBusy(true)
        setError(null)
        moveTo(request.sessionId, selectedId)
          .then(() => {
            settleMove()
          })
          .catch((reason) => {
            setBusy(false)
            setError(errorText(messages, reason && reason.code, reason instanceof Error ? reason.message : String(reason)))
          })
      }

      const title = request.displayTitle && request.displayTitle.length > 0 ? request.displayTitle : request.sessionId

      return h(
        'div',
        {
          style: S.overlay,
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) close()
          },
        },
        h('style', null, FOCUS_CSS),
        h(
          'div',
          {
            style: S.card,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'dsh-sm-dialog-title',
            onMouseDown: (event) => event.stopPropagation(),
          },
          h(
            'div',
            { style: S.header },
            h('h2', { style: S.title, id: 'dsh-sm-dialog-title' }, messages.dialogTitle),
            h('p', { style: S.desc }, format(messages.dialogDesc, { title })),
            current !== undefined
              ? h('p', { style: S.meta }, `${messages.current}: ${current.title || baseName(current.path)}`)
              : null,
          ),
          targets.length === 0
            ? h('p', { style: S.empty }, messages.empty)
            : h(
                'ul',
                { style: S.list, role: 'listbox', 'aria-label': messages.fieldLabel },
                targets.map((workspace, index) => {
                  const selected = selectedId === workspace.workspaceId
                  return h(
                    'li',
                    { key: workspace.workspaceId, style: S.row },
                    h(
                      'button',
                      {
                        type: 'button',
                        role: 'option',
                        'aria-selected': selected,
                        className: 'dsh-sm-opt',
                        style: {
                          ...S.option,
                          ...(selected
                            ? S.optionSelected
                            : hoveredId === workspace.workspaceId
                              ? { background: T.hover }
                              : null),
                        },
                        ref: index === 0 ? firstRef : undefined,
                        disabled: busy,
                        onMouseEnter: () => setHoveredId(workspace.workspaceId),
                        onMouseLeave: () => setHoveredId((value) => (value === workspace.workspaceId ? null : value)),
                        onClick: () => {
                          setSelectedId(workspace.workspaceId)
                          setError(null)
                        },
                      },
                      h(
                        'span',
                        { style: S.optionBody },
                        h('span', { style: S.optionTitle }, workspace.title || baseName(workspace.path)),
                        h('span', { style: S.optionPath }, workspace.path),
                      ),
                      selected ? h('span', { style: S.check, 'aria-hidden': 'true' }, '✓') : null,
                    ),
                  )
                }),
              ),
          error !== null ? h('div', { style: S.error, role: 'alert' }, error) : null,
          h(
            'div',
            { style: S.footer },
            h('span', { style: S.hint }, messages.hint),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-sm-btn',
                style: { ...S.button, ...(hoveredButton === 'cancel' && !busy ? { background: T.hover } : null) },
                disabled: busy,
                onMouseEnter: () => setHoveredButton('cancel'),
                onMouseLeave: () => setHoveredButton((value) => (value === 'cancel' ? null : value)),
                onClick: close,
              },
              messages.cancel,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-sm-btn',
                style: {
                  ...S.button,
                  ...S.buttonPrimary,
                  ...(hoveredButton === 'confirm' && !busy && selectedId !== null ? { opacity: 0.92 } : null),
                  ...(busy || selectedId === null ? { opacity: 0.5, cursor: 'default' } : null),
                },
                disabled: busy || selectedId === null,
                onMouseEnter: () => setHoveredButton('confirm'),
                onMouseLeave: () => setHoveredButton((value) => (value === 'confirm' ? null : value)),
                onClick: submit,
              },
              h('span', { style: S.buttonInline }, busy ? messages.moving : messages.confirm),
            ),
          ),
        ),
      )
    }

    // ---------------------------------------------------------------- styles

    // Menu row values mirror the host's `MenuItemButton` (font, spacing, hover).
    const CSS = [
      '.dsh-sm-menuItem{display:flex;align-items:center;gap:6px;width:100%;min-height:34px;',
      'padding:6px 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;',
      'cursor:pointer;font-size:13px;line-height:20px;font-family:inherit;text-align:left;',
      'color:var(--dsw-alias-label-primary)}',
      '.dsh-sm-menuItem:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dsh-sm-menuItem:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}',
      '.dsh-sm-menuIcon{display:inline-flex;flex:none;width:14px;height:14px;align-items:center;',
      'justify-content:center;color:var(--dsw-alias-label-secondary)}',
      '.dsh-sm-menuLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    ].join('')

    // ------------------------------------------------------------ entry point

    return {
      name: 'session-move',
      inject: ['slots', 'locale'],
      apply(ctx) {
        const messages = createMessages(ctx)
        ctx.effect(() => () => messages.dispose(), 'session-move:locale')

        ctx.effect(() => {
          const style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = CSS
          document.head.append(style)
          return () => style.remove()
        }, 'session-move:style')

        ctx.slots.inject(MENU_SLOT, () =>
          ctx.slots.register(
            {
              name: MENU_SLOT,
              id: 'session-move',
              order: 350,
              inject: () => ({
                hooks: { messages: messages.store },
                requestMove,
              }),
            },
            MoveMenuItem,
          ),
        )

        ctx.slots.inject(OVERLAY_SLOT, () =>
          ctx.slots.register(
            {
              name: OVERLAY_SLOT,
              id: 'session-move-dialog',
              order: 120,
              inject: () => ({
                hooks: { messages: messages.store, moveRequest },
                settleMove,
              }),
            },
            MoveDialog,
          ),
        )
      },
    }
  },
})
