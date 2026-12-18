import { useId, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { AgentAnswer, AgentQuestion, AgentQuestionActivity } from "../../../../packages/runtime/src/agent";
import type { AgentMessages } from "./agent-messages";
import { Button } from "./board-ui/buttons";
import { Choices } from "./board-ui/choices";
import { Textarea } from "./board-ui/textarea";

type Draft = { selected: number[]; text: string; skipped: boolean };

function tooLong(text: string) {
  return new TextEncoder().encode(text).length > 4096;
}

function QuestionField({ question, draft, messages, disabled, onChange }: {
  question: AgentQuestion;
  draft: Draft;
  messages: AgentMessages;
  disabled: boolean;
  onChange: (draft: Draft) => void;
}) {
  const promptId = useId();
  const inputId = useId();
  const { options, multiple = false } = question;
  const label = options ? messages.writeIn : messages.answer;
  return (
    <section className="question-field" aria-labelledby={promptId}>
      <div className="question-heading">
        <p id={promptId}>{question.question}</p>
        <Button className="action" disabled={disabled} onClick={() => onChange({ ...draft, skipped: !draft.skipped })}>
          {draft.skipped ? messages.undoSkip : messages.skip}
        </Button>
      </div>
      {draft.skipped ? <p className="activity-meta">{messages.skipped}</p> : (
        <>
          {options && multiple && <p className="activity-meta">{messages.chooseMultiple}</p>}
          {options && (
            <Choices labelledBy={promptId} multiple={multiple} disabled={disabled} selected={draft.selected}
              onChange={(selected) => onChange({ ...draft, selected, text: multiple ? draft.text : "" })}
              items={options.map((option) => (
                <>
                  {option.label}
                  {option.recommended && <span className="question-recommended"> · {messages.recommended}</span>}
                  {option.description && <span className="activity-meta">{option.description}</span>}
                </>
              ))} />
          )}
          <label className="sr-only" htmlFor={inputId}>{label}</label>
          <Textarea id={inputId} className="composer-input question-input" rows={1} autoResize
            disabled={disabled} value={draft.text} placeholder={label} aria-invalid={tooLong(draft.text)}
            onChange={(event) => {
              const text = event.currentTarget.value;
              onChange({ ...draft, text, selected: multiple || !text.trim() ? draft.selected : [] });
            }} />
          {tooLong(draft.text) && <p role="alert">{messages.answerTooLong}</p>}
        </>
      )}
    </section>
  );
}

export function QuestionActivity({ ref, activity, messages, workspaceId, sessionId, canAnswer }: {
  ref?: Ref<HTMLLIElement>;
  activity: AgentQuestionActivity;
  messages: AgentMessages;
  workspaceId: string;
  sessionId: string;
  canAnswer: boolean;
}) {
  const titleId = useId();
  const [drafts, setDrafts] = useState<Draft[]>(() => activity.questions.map(() => ({ selected: [], text: "", skipped: false })));
  const [state, setState] = useState<"idle" | "sending" | "stale" | "error">("idle");
  const sending = useRef(false);
  const status = useRef<HTMLSpanElement>(null);
  const pending = activity.status === "pending";
  const disabled = !canAnswer || state === "sending" || state === "stale";
  const complete = drafts.every(({ skipped, selected, text }) => skipped
    || ((selected.length > 0 || text.trim().length > 0) && !tooLong(text)));

  useLayoutEffect(() => {
    if (!pending && sending.current && document.activeElement === document.body) {
      status.current?.focus({ preventScroll: true });
    }
  }, [pending]);

  async function submit() {
    if (sending.current || disabled || !complete) return;
    sending.current = true;
    setState("sending");
    const answers = drafts.map<AgentAnswer>(({ selected, text, skipped }) =>
      skipped ? { skipped: true } : { selected, ...(text.trim() && { text }) });
    try {
      // The observation stream shows the first accepted answers, including those from another client.
      const result = await window.foina.answerAgentQuestion(workspaceId, sessionId, activity.id, answers);
      if (result.status === "stale") setState("stale");
    } catch {
      sending.current = false;
      setState("error");
    }
  }

  return (
    <li ref={ref} className="chat-activity chat-question" data-status={activity.status} data-testid="chat-question-activity">
      <section className="activity-body" aria-labelledby={titleId}>
        <div className="activity-heading">
          <h2 id={titleId}>{messages.questions}</h2>
          <span ref={status} className="activity-status" tabIndex={-1} role="status">
            {activity.status === "answered" ? messages.answered : activity.status === "expired" && messages.toolStatus.expired}
          </span>
        </div>
        {activity.questions.map((question, index) => {
          if (pending) {
            return (
              <QuestionField key={index} question={question} messages={messages} disabled={disabled} draft={drafts[index]}
                onChange={(next) => setDrafts((previous) => previous.map((draft, i) => i === index ? next : draft))} />
            );
          }
          const answer = activity.status === "answered" ? activity.answers[index] : undefined;
          return (
            <div key={index} className="question-field">
              <p className="activity-meta">{question.question}</p>
              {answer && ("skipped" in answer ? <p>{messages.skipped}</p> : (
                <>
                  {answer.selected.map((choice) => <p key={choice}>{question.options?.[choice].label}</p>)}
                  {answer.text && <p>{answer.text}</p>}
                </>
              ))}
            </div>
          );
        })}
        {pending && (
          <div className="activity-actions">
            <Button className="action activity-approve" disabled={!complete || disabled} onClick={() => void submit()}>
              {messages.submitAnswers}
            </Button>
            {state === "error" && <p role="alert">{messages.answerFailed}</p>}
          </div>
        )}
        {state === "stale" && <p className="activity-meta" role="status">{messages.requestHandled}</p>}
      </section>
    </li>
  );
}
