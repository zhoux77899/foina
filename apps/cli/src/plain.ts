import type { AgentActivity } from '../../../packages/runtime/src/agent'
import type { ConversationMessage } from '../../../packages/runtime/src/conversation'
import { messages } from './messages'
import { describeActivity, describeRun, describeWorkspace, safe, singleLine, timeline, type View } from './view'

export function createPlainView(write: (text: string) => void): View {
  let streaming: string | undefined
  let workspaceShown = false

  function flush() {
    if (streaming) write('\n')
    streaming = undefined
  }

  function line(text: string) {
    flush()
    write(text + '\n')
  }

  function message({ id, role, text }: ConversationMessage) {
    if (!text) return
    if (streaming !== id) {
      flush()
      write(role === 'user' ? messages.user : messages.assistant)
      streaming = id
    }
    write(safe(text))
  }

  function activity(item: AgentActivity, workspace: string) {
    if (item.kind === 'thinking' && item.status === 'running') return
    line(describeActivity(item, workspace))
    if (item.status !== 'pending') return
    line(item.kind === 'tool' ? messages.decide(item.id) : messages.answer(item.id))
  }

  return {
    busy: id => line(safe(messages.busy(id))),
    notice: text => line(safe(text)),
    close(error) {
      if (error) line(safe(error))
      else flush()
    },
    render({ workspace, snapshot, menu, model }, event) {
      if (!workspaceShown) {
        line(describeWorkspace(workspace))
        workspaceShown = true
      }
      if (!event) {
        if (menu) {
          for (const option of menu.options) line(option.command + '  ' + singleLine(option.label))
        } else if (model) line(messages.model + ' ' + singleLine(model.modelId))
        return
      }
      switch (event.type) {
        case 'snapshot':
          line(messages.session + ' ' + event.snapshot.session.id)
          for (const item of timeline(event.snapshot)) {
            if (item.kind === 'run') line(describeRun(item.run))
            if (item.kind === 'message') message(item.message)
            if (item.kind === 'activity') activity(item.activity, workspace)
          }
          if (event.snapshot.runs.at(-1)?.status !== 'running') flush()
          break
        case 'run':
          line(describeRun(event.run))
          event.messages.forEach(message)
          break
        case 'message': message(event.message); break
        case 'text': {
          if (streaming === event.messageId) write(safe(event.text))
          else {
            const target = snapshot?.messages.find(item => item.id === event.messageId)
            if (target) message({ ...target, text: event.text })
          }
          break
        }
        case 'activity': activity(event.activity, workspace); break
        case 'model': line(messages.model + ' ' + singleLine(event.model.modelId)); break
        case 'title': break
      }
    },
  }
}
