import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { AgentActivity } from "../../../../packages/runtime/src/agent";
import type { ConversationSnapshot, ConversationUpdate, ModelConfiguration, ModelRef, Run, SubmitResult } from "../../../../packages/runtime/src/conversation";
import type { SessionSummary } from "../shared/desktop";
import { ChatActivity } from "./chat-activity";
import { Button, IconButton } from "./board-ui/buttons";
import { Textarea } from "./board-ui/textarea";
import { ChatErrorCard } from "./chat-error-card";
import { ChatSkills } from "./chat-skills";
import { SendGlyph, StopGlyph } from "./icons";
import type { Messages } from "./messages";
import { ModelPicker } from "./model-picker";

export type ChatComposer = { text: string; draftModel?: ModelRef; sending?: boolean };

function applyUpdate(previous: ConversationSnapshot | null, event: ConversationUpdate): ConversationSnapshot | null {
  if (event.type === "snapshot") return event.snapshot;
  if (!previous || event.sequence <= previous.sequence) return previous;
  const snapshot = { ...previous, sequence: event.sequence };
  switch (event.type) {
    case "title": return { ...snapshot, session: { ...snapshot.session, title: event.title } };
    case "model": return { ...snapshot, model: event.model };
    case "activity": return {
      ...snapshot,
      activities: snapshot.activities.some(({ id }) => id === event.activity.id)
        ? snapshot.activities.map((activity) => activity.id === event.activity.id ? event.activity : activity)
        : [...snapshot.activities, event.activity],
    };
    case "message": return {
      ...snapshot,
      messages: snapshot.messages.some(({ id }) => id === event.message.id)
        ? snapshot.messages : [...snapshot.messages, event.message],
    };
    case "text": return {
      ...snapshot,
      messages: snapshot.messages.map((message) => message.id === event.messageId
        ? { ...message, text: message.text + event.text } : message),
    };
    case "run": return {
      ...snapshot,
      runs: snapshot.runs.some((run) => run.id === event.run.id)
        ? snapshot.runs.map((run) => run.id === event.run.id ? event.run : run)
        : [...snapshot.runs, event.run],
      messages: [...snapshot.messages, ...event.messages.filter(
        (message) => !snapshot.messages.some((existing) => existing.id === message.id),
      )],
    };
  }
}

export function Conversation({
  workspaceId, sessionId, configuration, messages, children, composerState, onInput, onDraftModel, submitPrompt,
  onAccepted, onTitle, openSettings, settingsShortcutRef, refreshModels,
}: {
  workspaceId: string;
  sessionId?: string;
  configuration: ModelConfiguration | null;
  messages: Messages;
  children: React.ReactNode;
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
  const { text, draftModel, sending = false } = composerState;
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [changingModel, setChangingModel] = useState(false);
  const [notice, setNotice] = useState<{ kind: "error" | "status"; message: string } | null>(null);
  const [offline, setOffline] = useState<"unavailable" | "legacy-runtime-active" | null>(null);
  const [reconnect, setReconnect] = useState(0);
  const timeline = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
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
      setSnapshot((previous) => applyUpdate(previous, update));
    });
    void window.foina.startObservation(workspaceId, sessionId, observationId).catch(() => retry("unavailable"));
    return () => {
      watching = false;
      listen();
      if (timeout !== undefined) clearTimeout(timeout);
      void window.foina.stopObservation(observationId).catch(() => undefined);
    };
  }, [workspaceId, sessionId, reconnect, refreshModels]);

  useLayoutEffect(() => {
    const container = timeline.current;
    if (container && pinned.current) container.scrollTop = container.scrollHeight;
  }, [snapshot]);

  useLayoutEffect(() => {
    const container = timeline.current;
    const footer = composer.current;
    if (!container || !footer) return;

    const reserveComposerSpace = () => {
      container.style.setProperty("--composer-height", `${footer.getBoundingClientRect().height}px`);
      if (pinned.current) container.scrollTop = container.scrollHeight;
    };

    reserveComposerSpace();
    const observer = new ResizeObserver(reserveComposerSpace);
    observer.observe(container, { box: "border-box" });
    observer.observe(footer, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  const selected = draftModel ?? snapshot?.model ?? configuration?.recentModel ?? null;
  const runs = snapshot?.runs ?? [];
  const latest = runs.at(-1);
  const active = latest?.status === "running" ? latest : undefined;
  const canSend = Boolean(selected && !sending && !active && !offline && !changingModel && (!sessionId || snapshot));

  async function choose(model: ModelRef) {
    if (!sessionId) {
      onDraftModel(model);
      return;
    }
    setChangingModel(true);
    try {
      await window.foina.setSessionModel(workspaceId, sessionId, model);
      setNotice(null);
    } catch {
      setNotice({ kind: "error", message: messages.modelFailures["model-unavailable"] });
    } finally {
      setChangingModel(false);
    }
  }

  async function send(prompt: string, retry?: Run) {
    if (!selected || !canSend || !prompt.trim()) return;
    setNotice(null);
    try {
      const result = await submitPrompt(prompt, selected, retry?.id);
      if (!result) return;
      if (result.status === "accepted") {
        pinned.current = true;
        if (!sessionId) onAccepted(result.session);
        setSnapshot((previous) => previous && !previous.runs.some((run) => run.id === result.run.id)
          ? { ...previous, runs: [...previous.runs, result.run] }
          : previous);
      } else {
        setNotice(result.status === "busy" ? { kind: "status", message: messages.runBusy }
          : { kind: "error", message: messages.modelFailures[result.reason] });
      }
    } catch {
      setNotice({ kind: "error", message: messages.submitFailed });
    }
  }

  async function stop(run: Run) {
    if (!sessionId) return;
    try {
      await window.foina.cancelRun(workspaceId, sessionId, run.id);
      setNotice((current) => current?.message === messages.stopFailed ? null : current);
    } catch {
      setNotice({ kind: "error", message: messages.stopFailed });
    }
  }

  const messageList = snapshot?.messages ?? [];
  const runsById = new Map(runs.map((run) => [run.id, run]));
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
  const composerStatus = notice?.kind === "status" ? notice.message
    : pending?.kind === "question" ? messages.agent.waitingForAnswer
    : pending ? messages.agent.waitingForApproval : active && !notice ? messages.runStatus.running : null;
  const reconnectButton = offline && (
    <Button className="action" onClick={() => setReconnect((current) => current + 1)}>{messages.retry}</Button>
  );
  return (
    <div className="conversation" data-testid="conversation">
      {children}
      <div className="conversation-scroll" data-testid="conversation-scroll" ref={timeline} onScroll={(event) => {
        const section = event.currentTarget;
        pinned.current = section.scrollHeight - section.scrollTop - section.clientHeight < 48;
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
        <div className="composer-feedback" role="status">{composerStatus}</div>
        {notice?.kind === "error" && <ChatErrorCard message={notice.message} />}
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
