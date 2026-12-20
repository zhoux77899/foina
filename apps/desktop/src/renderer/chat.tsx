import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { AgentActivity } from "../../../../packages/runtime/src/agent";
import { applyConversationUpdate, type ConversationSnapshot, type ModelConfiguration, type ModelRef, type Run, type SubmitResult } from "../../../../packages/runtime/src/conversation";
import type { SessionSummary } from "../shared/desktop";
import { ChatActivity } from "./chat-activity";
import { Button, IconButton } from "./board-ui/buttons";
import { Textarea } from "./board-ui/textarea";
import { ChatErrorCard } from "./chat-error-card";
import { ChatHeading } from "./chat-heading";
import { ChatSkills } from "./chat-skills";
import { SendGlyph, StopGlyph } from "./icons";
import type { Messages } from "./messages";
import { ModelPicker } from "./model-picker";

export type ChatComposer = { text: string; draftModel?: ModelRef; sending?: boolean; busyRunId?: string };

const questionScroll = { block: "start", container: "nearest" } as const;

function followsLatest(section: HTMLElement, question: HTMLElement | null) {
  if (section.scrollHeight - section.scrollTop - section.clientHeight < 48) return true;
  if (!question) return false;
  // Reflow can move the form in the timeline while its first question stays in place.
  const top = question.getBoundingClientRect().top - section.getBoundingClientRect().top;
  return Math.abs(top - parseFloat(getComputedStyle(question).scrollMarginBlockStart)) < 1;
}

export function Conversation({
  workspaceId, session, configuration, messages, composerState, onInput, onDraftModel, submitPrompt,
  onAccepted, onTitle, openSettings, settingsShortcutRef, refreshModels,
}: {
  workspaceId: string;
  session?: SessionSummary;
  configuration: ModelConfiguration | null;
  messages: Messages;
  composerState: ChatComposer;
  onInput: (text: string) => void;
  onDraftModel: (model: ModelRef) => void;
  submitPrompt: (text: string, model: ModelRef, retryRunId?: string) => Promise<SubmitResult | undefined>;
  onAccepted: (session: SessionSummary) => void;
  onTitle: (title: string) => void;
  openSettings: () => void;
  settingsShortcutRef?: Ref<HTMLButtonElement>;
  refreshModels: () => void;
}) {
  const textLabel = useId();
  const sessionId = session?.id;
  const { text, draftModel, sending = false, busyRunId } = composerState;
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [changingModel, setChangingModel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState<"unavailable" | "legacy-runtime-active" | null>(null);
  const [reconnect, setReconnect] = useState(0);
  const timeline = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const pendingQuestion = useRef<HTMLLIElement>(null);
  const titleObserver = useRef(onTitle);
  useLayoutEffect(() => { titleObserver.current = onTitle; }, [onTitle]);

  useEffect(() => {
    if (!sessionId) return;
    const observationId = crypto.randomUUID();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let watching = true;
    function retry(code: "unavailable" | "legacy-runtime-active") {
      if (!watching) return;
      setOffline(code);
      if (code === "unavailable") timeout ??= setTimeout(() => setReconnect((current) => current + 1), 650);
    }
    const listen = window.foina.onConversation((event) => {
      if (event.observationId !== observationId) return;
      if ("error" in event) {
        retry(event.error);
        return;
      }
      const update = event.update;
      if (update.type === "snapshot") {
        setOffline(null);
        titleObserver.current(update.snapshot.session.title);
      } else if (update.type === "title") {
        titleObserver.current(update.title);
      } else if (update.type === "run" && update.run.status !== "running") {
        refreshModels();
      }
      setSnapshot((previous) => applyConversationUpdate(previous, update));
    });
    void window.foina.startObservation(workspaceId, sessionId, observationId).catch(() => retry("unavailable"));
    return () => {
      watching = false;
      listen();
      if (timeout !== undefined) clearTimeout(timeout);
      void window.foina.stopObservation(observationId).catch(() => undefined);
    };
  }, [workspaceId, sessionId, reconnect, refreshModels]);

  const followLatest = useCallback(() => {
    const container = timeline.current;
    if (!container || !pinned.current) return;
    if (pendingQuestion.current) pendingQuestion.current.scrollIntoView(questionScroll);
    else container.scrollTop = container.scrollHeight;
  }, []);

  useLayoutEffect(followLatest, [snapshot, followLatest]);

  useLayoutEffect(() => {
    const container = timeline.current;
    const footer = composer.current;
    if (!container || !footer) return;

    const reserveComposerSpace = () => {
      container.style.setProperty("--composer-height", `${footer.getBoundingClientRect().height}px`);
      followLatest();
    };

    reserveComposerSpace();
    const observer = new ResizeObserver(reserveComposerSpace);
    observer.observe(container, { box: "border-box" });
    observer.observe(footer, { box: "border-box" });
    return () => observer.disconnect();
  }, [followLatest]);

  const selected = draftModel ?? snapshot?.model ?? configuration?.recentModel ?? null;
  const runs = snapshot?.runs ?? [];
  const runsById = new Map(runs.map((run) => [run.id, run]));
  const latest = runs.at(-1);
  const active = latest?.status === "running" ? latest : undefined;
  // The busy response can arrive before the observation includes the accepted Run.
  const conflictRunId = busyRunId && snapshot && !offline && (runsById.has(busyRunId) ? active?.id : busyRunId);
  const canSend = Boolean(selected && !sending && !active && !conflictRunId && !offline && !changingModel && (!sessionId || snapshot));

  async function choose(model: ModelRef) {
    if (!sessionId) {
      onDraftModel(model);
      return;
    }
    setChangingModel(true);
    try {
      await window.foina.setSessionModel(workspaceId, sessionId, model);
      setError(null);
    } catch {
      setError(messages.modelFailures["model-unavailable"]);
    } finally {
      setChangingModel(false);
    }
  }

  async function send(prompt: string, retry?: Run) {
    if (!selected || !canSend || !prompt.trim()) return;
    setError(null);
    try {
      const result = await submitPrompt(prompt, selected, retry?.id);
      if (!result) return;
      if (result.status === "accepted") {
        pinned.current = true;
        if (!sessionId) onAccepted(result.session);
        setSnapshot((previous) => previous && !previous.runs.some((run) => run.id === result.run.id)
          ? { ...previous, runs: [...previous.runs, result.run] }
          : previous);
      } else if (result.status === "failed") {
        setError(messages.modelFailures[result.reason]);
      }
    } catch {
      setError(messages.submitFailed);
    }
  }

  async function stop(run: Run) {
    if (!sessionId) return;
    try {
      await window.foina.cancelRun(workspaceId, sessionId, run.id);
      setError((current) => current === messages.stopFailed ? null : current);
    } catch {
      setError(messages.stopFailed);
    }
  }

  const messageList = snapshot?.messages ?? [];
  const lastAssistantMessage = new Map<string, string>();
  for (const message of messageList) {
    if (message.role === "assistant") lastAssistantMessage.set(message.runId, message.id);
  }
  const activitiesByMessage = new Map<string, AgentActivity[]>();
  const liveActivities = snapshot?.activities ?? [];
  for (const activity of liveActivities) {
    const activities = activitiesByMessage.get(activity.afterMessageId);
    if (activities) activities.push(activity);
    else activitiesByMessage.set(activity.afterMessageId, [activity]);
  }
  const pending = liveActivities.find((activity) => activity.runId === active?.id && activity.status === "pending");
  const latestUser = messageList.find((message) => message.id === latest?.userMessageId);
  const canRetry = latest && latest.status !== "completed" && latest.status !== "running";
  const waiting = pending && {
    id: pending.id, runId: pending.runId,
    status: pending.kind === "question" ? messages.agent.waitingForAnswer : messages.agent.waitingForApproval,
  };
  const unsent = busyRunId && (conflictRunId ? messages.runBusy(conflictRunId)
    : canSend && text.trim() ? messages.canResend : messages.notSent);
  const composerStatus = waiting?.status ?? (active && !unsent && !error ? messages.runStatus.running : null);
  const reconnectButton = offline && (
    <Button className="action" onClick={() => setReconnect((current) => current + 1)}>{messages.retry}</Button>
  );
  return (
    <div className="conversation" data-testid="conversation">
      {session && (
        <ChatHeading workspaceId={workspaceId} session={session} runs={runs} waiting={waiting} messages={messages} />
      )}
      <div className="conversation-scroll" data-testid="conversation-scroll" ref={timeline} onScroll={(event) => {
        pinned.current = followsLatest(event.currentTarget, pendingQuestion.current);
      }}>
        <ol className="conversation-messages" data-testid="conversation-messages">
          {messageList.map((message) => {
            const run = message.role === "assistant" ? runsById.get(message.runId) : undefined;
            const activities = activitiesByMessage.get(message.id);
            const runEnd = run && lastAssistantMessage.get(run.id) === message.id
              && (run.endReason || run.status === "failed" || run.status === "interrupted" || run.status === "canceled")
              ? <RunEnd run={run} announce={run.id === latest?.id} messages={messages} /> : null;
            return (
              <Fragment key={message.id}>
                {(message.text || (runEnd && !activities)) && (
                  <li className="conversation-message" data-role={message.role}>
                    <span className="sr-only">{message.role === "user" ? messages.userMessage : messages.assistantMessage}</span>
                    {message.text && <p className="message-text">{message.text}</p>}
                    {!activities && runEnd}
                  </li>
                )}
                {sessionId && activities?.map((activity) => (
                  <ChatActivity key={activity.id} activity={activity} messages={messages.agent}
                    workspaceId={workspaceId} workspacePath={snapshot?.session.workspacePath ?? ""} sessionId={sessionId}
                    questionRef={pending?.id === activity.id ? pendingQuestion : undefined}
                    canAnswer={pending?.id === activity.id && !offline} />
                ))}
                {activities && runEnd && <li className="conversation-message">{runEnd}</li>}
              </Fragment>
            );
          })}
        </ol>
      </div>
      <div className="composer" ref={composer} data-testid={sessionId ? undefined : "session-draft"}>
        {offline === "legacy-runtime-active" && (
          <ChatErrorCard message={messages.legacyRuntime}>{reconnectButton}</ChatErrorCard>
        )}
        {offline === "unavailable" && (
          <div className="composer-feedback">
            <span role="status">{messages.observationLost}</span>
            {reconnectButton}
          </div>
        )}
        <div className="composer-feedback" role="status">
          {unsent && <span>{unsent}</span>}
          {composerStatus}
        </div>
        {error && <ChatErrorCard message={error} />}
        <form className="composer-form" onSubmit={(event) => { event.preventDefault(); void send(text); }}>
          <label className="sr-only" htmlFor={textLabel}>{messages.prompt}</label>
          <Textarea
            id={textLabel}
            className="composer-input"
            data-testid="chat-prompt"
            placeholder={messages.prompt}
            autoResize
            rows={1}
            value={text}
            readOnly={sending}
            onChange={(event) => onInput(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!active) void send(text);
              }
            }}
          />
          <div className="composer-actions">
            {(!selected || latest?.failure) && (
              <Button className="action" ref={settingsShortcutRef} onClick={openSettings}>{messages.configureModels}</Button>
            )}
            {canRetry && latestUser && (
              <Button className="action" disabled={!canSend} onClick={() => void send(latestUser.text, latest)}>
                {messages.retry}
              </Button>
            )}
            <ChatSkills workspaceId={workspaceId} messages={messages.agent} disabled={sending}
              onSelect={(name) => {
                onInput(`${text}${text && !/\s$/.test(text) ? " " : ""}$${name} `);
                requestAnimationFrame(() => {
                  const field = composer.current?.querySelector("textarea");
                  field?.focus();
                  field?.setSelectionRange(field.value.length, field.value.length);
                });
              }} />
            <div className="composer-end">
              <ModelPicker configuration={configuration} selected={selected} messages={messages} pending={changingModel}
                variant="ghost" onChange={(model) => void choose(model)} />
              {active
                ? <IconButton className="action icon-action composer-primary" icon={StopGlyph} label={messages.stop}
                  onClick={() => void stop(active)} />
                : <IconButton className="action icon-action composer-primary" icon={SendGlyph} label={messages.send}
                  type="submit" disabled={!canSend || !text.trim()} />}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

function RunEnd({ run, announce, messages }: {
  run: Run;
  announce: boolean;
  messages: Messages;
}) {
  const { status, endReason, failure } = run;
  if (status === "canceled" || endReason === "blocked") {
    return <p className="conversation-feedback" role={announce ? "status" : undefined}>
      {endReason === "blocked" ? messages.runEndReason.blocked : messages.runStatus.canceled}
    </p>;
  }
  if (status !== "failed" && status !== "interrupted") return null;
  return <ChatErrorCard message={endReason ? messages.runEndReason[endReason] : messages.runStatus[status]}
    announce={announce} detail={failure ? messages.modelFailures[failure] : undefined} />;
}
