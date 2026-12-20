import {
  Editor, matchesKey, ProcessTerminal, ScrollView, sliceByColumn, TuiAltScreen, truncateToWidth, visibleWidth, VStack, wrapTextWithAnsi,
  type AutocompleteProvider, type Terminal,
} from '@earendil-works/pi-tui'
import type { AgentActivity, AgentToolActivity } from '../../../packages/runtime/src/agent'
import {
  describeActivity, describeRun, describeToolAccess, describeWorkspace, displayPath, safe, singleLine, timeline,
  type Screen, type Submit, type View,
} from './view'
import { terminalMessages as messages } from './terminal-messages'
import { QuestionForm, type Choice } from './terminal-question'

const style = (code: string) => (text: string) => process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`
const accent = style('1;38;2;189;227;90')
const muted = style('2')
const strong = style('1')
const warning = style('33')
const theme = {
  borderColor: muted,
  selectList: { selectedPrefix: accent, selectedText: strong, description: muted, scrollInfo: muted, noMatch: muted },
}

// Offer Foina commands only. File discovery belongs to the Runtime.
const commands: AutocompleteProvider = {
  async getSuggestions(lines, row, col) {
    const prefix = lines[0]
    if (lines.length !== 1 || row || col !== prefix.length || !prefix.startsWith('/')) return null
    const items = Object.entries(messages.commands).filter(([name]) => name.startsWith(prefix))
      .map(([value, description]) => ({ value, label: value, description }))
    return items.length ? { prefix, items } : null
  },
  applyCompletion(_lines, _row, _col, item) {
    const value = item.value + ' '
    return { lines: [value], cursorLine: 0, cursorCol: value.length }
  },
}

function history(state: Screen, width: number, wrapped: WeakMap<object, string[]>) {
  const { snapshot, workspace } = state
  const session = snapshot ? messages.session + ' ' + singleLine(snapshot.session.id) : messages.draft
  const lines = wrapTextWithAnsi(accent('◆ ' + messages.brand) + muted('  ·  ' + session + '\n' + displayPath(workspace)), width)
  // Keep status after each Run, so a long reply can complete without redrawing earlier rows.
  let status = ''
  let approvalRow = -1
  for (const item of snapshot ? timeline(snapshot) : []) {
    if (item.kind === 'run') {
      if (status) lines.push(...wrapTextWithAnsi(status, width))
      lines.push('')
      status = muted(safe(describeRun(item.run)))
      continue
    }
    const key = item.kind === 'message' ? item.message : item.activity
    if (item.kind === 'activity' && item.activity.kind === 'tool' && item.activity.status === 'pending') {
      approvalRow = lines.length
    }
    let rows = wrapped.get(key)
    if (!rows) {
      let text: string
      if (item.kind === 'message') {
        const body = safe(item.message.text)
        text = item.message.role === 'user' ? accent('› ') + strong(body) : muted('• ') + body
      } else {
        const paint = item.activity.status === 'pending' ? warning : muted
        const detail = item.activity.kind === 'question' && item.activity.status === 'pending'
          ? messages.questionPending(item.activity.id) : describeActivity(item.activity, workspace)
        text = paint(safe(detail))
      }
      rows = wrapTextWithAnsi(text, width)
      wrapped.set(key, rows)
    }
    for (const row of rows) lines.push(row)
  }
  if (status) lines.push(...wrapTextWithAnsi(status, width))
  return { lines, approvalRow }
}

function approvalSummary(activity: AgentToolActivity, workspace: string, width: number, available: number) {
  const { tool, id } = activity
  const action = [tool.action, describeToolAccess(activity)].filter(Boolean).join(' · ')
  let title = action
  if ('external' in tool && tool.external) {
    title = messages.external(action)
    if (visibleWidth(title) > width) title = messages.compactExternal(action)
  }
  const rows = wrapTextWithAnsi(warning(title), width)
  const context = describeWorkspace(workspace)
  const path = displayPath(tool.action === 'invalid' ? tool.name : tool.path)
  const paths = wrapTextWithAnsi(warning(context + '\n' + path), width)
  const request = wrapTextWithAnsi(muted(singleLine(id)), width)
  const command = tool.action === 'run_command' ? safe(JSON.stringify(tool.command)) : undefined
  const pathRows = available - rows.length - request.length - (command ? 1 : 0)
  if (paths.length <= pathRows) {
    rows.push(...paths)
  } else if (!command || rows.length + 2 <= available) {
    // Keep the target and ID beside the choices. Full arguments remain in the scrollable transcript.
    if (pathRows > 1) rows.push(warning(truncateToWidth(context, width, '…')))
    const compact = path + '  ·  ' + context
    const offset = visibleWidth(path) - width + 1
    const target = offset > 1 ? '…' + sliceByColumn(path, offset, width - 1, true) : path
    rows.push(warning(visibleWidth(compact) <= width ? compact : target))
  }
  if (command) rows.push(warning(truncateToWidth(command, width, '…')))
  if (rows.length + request.length <= available) rows.push(...request)
  return rows
}

function footer(parts: string[], width: number): string[] {
  const rows: string[] = []
  for (const part of parts) {
    const last = rows.at(-1)
    const joined = last + '  ·  ' + part
    if (last && visibleWidth(joined) <= width) rows[rows.length - 1] = joined
    else rows.push(truncateToWidth(part, width, '…'))
  }
  return rows.map(muted)
}

function reviewRows(label: string, answer: string, current: boolean, width: number) {
  const indent = width > 2 ? '  ' : ' '
  const prefix = current ? accent('›' + indent.slice(1)) : indent
  const question = safe(label)
  const reply = '→  ' + safe(answer)
  const full = question + '  ' + reply
  const available = width - indent.length
  const text = full.includes('\n') || visibleWidth(full) > available ? question + '\n' + reply : full
  return wrapTextWithAnsi(text, available).map((row, index) =>
    (index ? indent : prefix) + (current ? strong(row) : row))
}

export function createTerminal(submit: Submit, terminal: Terminal = new ProcessTerminal()): View {
  const tui = new TuiAltScreen(terminal)
  const prompt = new Editor(tui, theme, { paddingX: 1 })
  prompt.setAutocompleteProvider(commands)
  let screen: Screen
  let pending: AgentActivity | undefined
  let form: QuestionForm | undefined
  let responding = false
  let menuCursor = 0
  let approvalCursor = -1
  let notice = ''
  let unsentRunId: string | undefined
  let sending: 'prompt' | 'command' | undefined
  let transcript: ReturnType<typeof history> | undefined
  let previousWidth = 0
  let wrapped = new WeakMap<object, string[]>()

  function active() {
    const latest = screen.snapshot?.runs.at(-1)
    return latest?.status === 'running' ? latest : undefined
  }

  function waitingForRun() {
    // The busy response can arrive before the Run event or after its final status.
    return !!unsentRunId && !screen.snapshot?.runs.findLast(run => run.id === unsentRunId)
  }

  function isCommand(text: string) {
    return text.startsWith('/') && !text.startsWith('//')
  }

  async function send(line: string) {
    if (!line || (sending && line !== '/exit')) return
    conversation.scrollToEnd()
    notice = ''
    sending = isCommand(line) ? 'command' : 'prompt'
    if (sending === 'prompt') unsentRunId = undefined
    try {
      const accepted = await submit(line)
      if (sending === 'prompt' && !prompt.getText()) {
        if (!accepted) prompt.setText(line)
        else if (pending) responding = true
      }
    } finally {
      sending = undefined
      tui.requestRender()
    }
  }

  prompt.onSubmit = text => {
    if (!text) return
    prompt.addToHistory(text)
    void send(text)
  }

  function choices(): Choice[] {
    if (screen.menu) return screen.menu.options.map(({ label, detail, command }) => ({
      label: detail ? label + ' · ' + detail : label,
      choose: () => void send(command),
    }))
    if (form) return form.choices()
    const id = pending!.id
    return [
      { label: messages.approval, choose: () => void send('/approve ' + id) },
      { label: messages.deny, choose: () => void send('/deny ' + id) },
    ]
  }

  function editor() {
    return screen.menu ? undefined : responding ? form?.input : prompt
  }

  function handleInput(data: string) {
    if (!screen) {
      if (matchesKey(data, 'ctrl+c')) void send('/exit')
      return
    }
    const input = editor()
    const run = active()
    if (matchesKey(data, 'ctrl+c')) {
      if (input?.getText()) input.setText('')
      else void send('/exit')
    } else if (matchesKey(data, 'escape') && !input?.isShowingAutocomplete()) {
      if (screen.menu) void send('/close')
      else if (responding) {
        if (!form?.back()) responding = false
      } else if (run) void send('/cancel ' + run.id)
    } else if (screen.menu || (responding && !input)) {
      // Bring the choices back into view before acting on a hidden selection.
      if (!conversation.isFollowingEnd) {
        conversation.scrollToEnd()
        return
      }
      const items = choices()
      let cursor = screen.menu ? menuCursor : form?.cursor ?? approvalCursor
      if (matchesKey(data, 'down')) cursor = (cursor + 1) % items.length
      else if (matchesKey(data, 'up')) cursor = cursor <= 0 ? items.length - 1 : cursor - 1
      else {
        const item = items[cursor]
        if (matchesKey(data, 'enter') || (item?.toggle && matchesKey(data, 'space'))) item?.choose()
        return
      }
      if (screen.menu) menuCursor = cursor
      else if (form) form.cursor = cursor
      else approvalCursor = cursor
    } else if (pending && !responding && matchesKey(data, 'tab') && !prompt.isShowingAutocomplete()) {
      conversation.scrollToEnd()
      responding = true
      approvalCursor = -1
    } else if (input) {
      if (input === prompt) {
        prompt.disableSubmit = !!sending || ((!!run || waitingForRun()) && !isCommand(prompt.getText().trimStart()))
      }
      input.handleInput(data)
    }
  }

  function shortcutsFor(width: number) {
    const hint = screen.menu ? messages.select : responding ? form?.hint ?? messages.select
      : pending ? messages.pending : active() ? messages.running : waitingForRun() ? [] : messages.ready
    const model = screen.model ? singleLine(screen.model.modelId) : messages.chooseModel
    return footer([...hint, model], width)
  }

  function renderEditor(width: number): string[] {
    if (!screen || width < 2) return []
    const input = editor()
    if (!input) return []
    input.focused = true
    const rows = input.render(width)
    if (rows[1]?.startsWith(' ')) rows[1] = accent('›') + rows[1].slice(1)
    return [...rows, ...shortcutsFor(width)]
  }

  function renderConversation(width: number): string[] {
    if (width < 2) return []
    if (!screen) return wrapTextWithAnsi(notice, width)
    if (previousWidth !== width) {
      wrapped = new WeakMap()
      transcript = undefined
      previousWidth = width
    }
    transcript ??= history(screen, width, wrapped)
    const lines = [...transcript.lines, '']
    if (unsentRunId) {
      const id = waitingForRun() ? unsentRunId : active()?.id
      const text = prompt.getText().trim()
      const reminder = id ? messages.busy(singleLine(id))
        : text && !isCommand(text) ? messages.canResend : messages.notSent
      lines.push(...wrapTextWithAnsi(warning(reminder), width))
    }
    if (notice) {
      for (const row of wrapTextWithAnsi(warning(notice), width)) lines.push(row)
    }
    if (!screen.menu && !responding) return lines
    const controls = lines.length
    const title = screen.menu ? messages.commands[screen.menu.kind === 'model' ? '/model' : '/join'] : form?.title
    if (title) lines.push(...wrapTextWithAnsi(strong(singleLine(title)), width))
    if (editor()) return lines
    const shortcuts = shortcutsFor(width)
    const items = choices()
    const selected = screen.menu ? menuCursor : form?.cursor ?? approvalCursor
    const limit = items[0]?.answer !== undefined ? items.length : Math.max(2, Math.min(8, terminal.rows - 6))
    const start = Math.max(0, Math.min(selected - Math.floor(limit / 2), items.length - limit))
    let reviewEnd = Infinity
    items.slice(start, start + limit).forEach(({ label, answer }, i) => {
      const current = i + start === selected
      if (answer !== undefined) {
        const rows = reviewRows(label, answer, current, width)
        if (current) {
          // Keep the selected answer in view. Submit makes all answers available by scrolling.
          reviewEnd = lines.length + Math.max(1, terminal.rows - shortcuts.length - 2)
        }
        lines.push(...rows)
        return
      }
      const text = (current ? accent('› ') : '  ') + singleLine(label)
      if (current) {
        for (const row of wrapTextWithAnsi(strong(text), width)) lines.push(row)
      } else lines.push(truncateToWidth(text, width, '…'))
    })
    if (items.length > limit || lines.length > reviewEnd) {
      const marker = lines.length > reviewEnd ? '… ' : ''
      lines.length = Math.min(lines.length, reviewEnd)
      lines.push(truncateToWidth(muted(`${marker}${selected + 1}/${items.length}`), width, '…'))
    }
    // Repeat the request beside the decision only when its header has scrolled out of view.
    const top = lines.length + shortcuts.length - terminal.rows
    if (responding && !screen.menu && pending?.kind === 'tool' && transcript.approvalRow < top) {
      const available = terminal.rows - (lines.length - controls)
      const summary = approvalSummary(pending, screen.workspace, width, available)
      lines.splice(controls, 0, ...summary)
      shortcuts.length = Math.max(0, Math.min(shortcuts.length, available - summary.length))
    }
    lines.push(...shortcuts)
    return lines
  }

  const conversation = new ScrollView({
    render: renderConversation, invalidate() { transcript = undefined },
  }, { primary: true, follow: 'end' })
  const composer = { render: renderEditor, handleInput, invalidate() {} }
  tui.setLayoutRoot(new VStack([{ component: conversation, basis: 0, grow: 1 }, composer]))
  tui.setFocus(composer)
  function stop(error?: string) {
    // By default pi-tui replays the entire document onto the restored shell.
    tui.stop({ preserveScreen: true })
    if (error) terminal.write(safe(error) + '\n')
  }
  try {
    tui.start()
  } catch (error) {
    stop()
    throw error
  }
  return {
    render(state) {
      if (screen?.snapshot !== state.snapshot || screen?.workspace !== state.workspace) transcript = undefined
      if (screen?.snapshot?.session.id !== state.snapshot?.session.id) {
        unsentRunId = undefined
        tui.resetTextSelection()
        conversation.scrollToEnd()
      }
      if (screen?.menu !== state.menu) {
        conversation.scrollToEnd()
        menuCursor = 0
        approvalCursor = -1
      }
      screen = state
      const run = active()
      const activity = state.snapshot?.activities.find(item => item.runId === run?.id && item.status === 'pending')
      if (pending?.id !== activity?.id) {
        conversation.scrollToEnd()
        pending = activity
        // The editor clears on submit. A busy response may still restore that draft.
        responding = !!pending && sending !== 'prompt' && !prompt.getText()
        approvalCursor = -1
        form = activity?.kind === 'question' ? new QuestionForm(
          activity.questions, new Editor(tui, theme, { paddingX: 1 }),
          answers => void send('/answer ' + activity.id + ' ' + JSON.stringify(answers)),
        ) : undefined
      }
      tui.requestRender()
    },
    busy(runId) {
      unsentRunId = runId
      conversation.scrollToEnd()
      tui.requestRender()
    },
    notice(text) {
      notice = safe(text)
      conversation.scrollToEnd()
      tui.requestRender()
    },
    close(error) {
      // Let Node finish the current Windows console read before restoring line input.
      // Switching inside the key handler can block exit until the next Enter.
      if (process.platform === 'win32' && terminal instanceof ProcessTerminal) {
        process.stdin.pause()
        setImmediate(() => stop(error))
      } else stop(error)
    },
  }
}
