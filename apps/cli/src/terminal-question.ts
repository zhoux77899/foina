import type { Editor } from '@earendil-works/pi-tui'
import type { AgentAnswer, AgentQuestion } from '../../../packages/runtime/src/agent'
import { terminalMessages as messages } from './terminal-messages'

export interface Choice {
  label: string
  answer?: string
  toggle?: boolean
  choose(): void
}

export class QuestionForm {
  private readonly answers: AgentAnswer[] = []
  private index = 0
  private writing = false
  private selected = new Set<number>()
  private text = ''
  cursor = 0

  constructor(
    private readonly questions: AgentQuestion[],
    private readonly editor: Editor,
    private readonly send: (answers: AgentAnswer[]) => void,
  ) {
    editor.onSubmit = (text) => {
      if (!text && !this.questions[this.index].multiple) return
      this.text = text
      this.writing = false
      if (!this.questions[this.index].multiple) this.save({ selected: [], text })
      else this.cursor = this.questions[this.index].options?.length ?? 0
    }
    editor.onChange = () => { editor.disableSubmit = Buffer.byteLength(editor.getExpandedText().trim()) > 4096 }
  }

  get input() {
    return this.writing ? this.editor : undefined
  }

  get title() {
    const question = this.questions[this.index]
    if (!question) return messages.review
    return messages.question(this.index + 1, this.questions.length) + '  ·  ' + question.question
  }

  get hint() {
    if (this.writing) return this.editor.disableSubmit ? messages.tooLong : messages.writeHint
    return this.questions[this.index]?.multiple ? messages.multiple : messages.select
  }

  back() {
    if (!this.writing) return false
    this.writing = false
    return true
  }

  private open(index: number) {
    this.index = index
    this.cursor = 0
    const answer = this.answers[index]
    this.selected = new Set(answer && 'selected' in answer ? answer.selected : [])
    this.text = answer && 'text' in answer ? answer.text ?? '' : ''
  }

  private save(answer: AgentAnswer) {
    this.answers[this.index] = answer
    this.open(this.answers.length)
  }

  choices(): Choice[] {
    const question = this.questions[this.index]
    if (!question) {
      const review = this.answers.map((answer, i) => {
        const { question, options } = this.questions[i]
        const detail = 'skipped' in answer ? messages.skip
          : [...answer.selected.map((index) => options![index].label), answer.text].filter(Boolean).join(', ')
        return { label: question, answer: detail, choose: () => this.open(i) }
      })
      return [...review, { label: messages.confirm, choose: () => this.send(this.answers) }]
    }
    const choices: Choice[] = (question.options ?? []).map((option, index) => {
      const mark = question.multiple ? (this.selected.has(index) ? '[x] ' : '[ ] ') : ''
      const label = [mark + option.label, option.recommended && messages.recommended, option.description]
        .filter(Boolean).join('  ·  ')
      return {
        label,
        toggle: question.multiple,
        choose: () => {
          if (!question.multiple) this.save({ selected: [index] })
          else if (this.selected.has(index)) this.selected.delete(index)
          else this.selected.add(index)
        },
      }
    })
    choices.push({
      label: this.text || messages.writeIn,
      choose: () => {
        this.writing = true
        this.editor.setText(this.text)
      },
    })
    choices.push({ label: messages.skip, choose: () => this.save({ skipped: true }) })
    if (question.multiple && (this.selected.size || this.text)) {
      choices.push({
        label: messages.next,
        choose: () => this.save({ selected: [...this.selected], ...(this.text && { text: this.text }) }),
      })
    }
    return choices
  }
}
