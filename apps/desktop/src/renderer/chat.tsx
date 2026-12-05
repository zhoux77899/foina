import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ConversationSnapshot, ConversationUpdate, ModelConfiguration, ModelRef, Run } from "../../../../packages/runtime/src/conversation";
import type { SessionSummary } from "../shared/desktop";
import { Button } from "./board-ui/buttons";
import type { Messages } from "./messages";
import { ModelPicker } from "./model-picker";

function applyUpdate(previous: ConversationSnapshot | null, event: ConversationUpdate): ConversationSnapshot | null {
  if (event.type === "snapshot") return event.snapshot;
  if (!previous || event.sequence <= previous.sequence) return previous;
  const snapshot = { ...previous, sequence: event.sequence };
  switch (event.type) {
    case "title": return { ...snapshot, session: { ...snapshot.session, title: event.title } };
    case "model": return { ...snapshot, model: event.model };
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
  workspaceId, sessionId, configuration, messages, children, initialText, onInput, onConsumed,
  onAccepted, onTitle, openSettings, refreshModels,
}: {
  workspaceId: string;
  sessionId?: string;
  configuration: ModelConfiguration | null;
  messages: Messages;
  children: React.ReactNode;
  initialText: string;
  onInput: (text: string) => void;
  onConsumed: (text: string) => void;
  onAccepted: (session: SessionSummary) => void;
  onTitle: (title: string) => void;
  openSettings: () => void;
  refreshModels: () => void;
}) {
  const textLabel = useId();
  const [text, setText] = useState(initialText);
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [draftModel, setDraftModel] = useState<ModelRef | undefined>();
  const [sending, setSending] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [changingModel, setChangingModel] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [offline, setOffline] = useState<"unavailable" | "legacy-runtime-active" | null>(null);
  const [reconnect, setReconnect] = useState(0);
  const request = useRef<{ id: string; text: string; retryRunId?: string } | undefined>(undefined);
  const pending = useRef(false);
  const timeline = useRef<HTMLDivElement>(null);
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

  const selected = draftModel ?? snapshot?.model ?? configuration?.recentModel ?? null;
  const runs = snapshot?.runs ?? [];
  const latest = runs.at(-1);
  const active = latest?.status === "running" ? latest : undefined;
  const latestStatus = latest ? messages.runStatus[latest.status] : "";
  const canSend = Boolean(selected && !sending && !active && !offline && !changingModel && (!sessionId || snapshot));

  async function choose(model: ModelRef) {
    if (!sessionId) {
      setDraftModel(model);
      return;
    }
    setChangingModel(true);
    try {
      await window.foina.setSessionModel(workspaceId, sessionId, model);
      setStatus(null);
    } catch {
      setStatus(messages.modelFailures["model-unavailable"]);
    } finally {
      setChangingModel(false);
    }
  }

  async function send(prompt: string, retry?: Run) {
    if (!canSend || !prompt.trim() || pending.current) return;
    pending.current = true;
    setStatus(null);
    setSending(true);
    if (!request.current || request.current.text !== prompt || request.current.retryRunId !== retry?.id) {
      request.current = { id: crypto.randomUUID(), text: prompt, retryRunId: retry?.id };
    }
    try {
      const result = await window.foina.submitPrompt({
        workspaceId, sessionId, text: prompt, requestId: request.current.id, retryRunId: retry?.id,
        ...(selected ? { model: selected } : {}),
      });
      request.current = undefined;
      if (result.status === "accepted") {
        if (!retry) {
          onConsumed(prompt);
          setText((previous) => previous === prompt ? "" : previous);
        }
        pinned.current = true;
        if (!sessionId) onAccepted(result.session);
        setSnapshot((previous) => previous && !previous.runs.some((run) => run.id === result.run.id)
          ? { ...previous, runs: [...previous.runs, result.run] }
          : previous);
      } else {
        setStatus(result.status === "busy" ? messages.runBusy : messages.modelFailures[result.reason]);
      }
    } catch {
      setStatus(messages.submitFailed);
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  async function stop(run: Run) {
    if (!sessionId) return;
    try {
      await window.foina.cancelRun(workspaceId, sessionId, run.id);
    } catch {
      setStatus(messages.stopFailed);
    }
  }

  async function exportSession() {
    if (!sessionId || exporting) return;
    setExporting(true);
    const result = await window.foina.exportConversation(workspaceId, sessionId).catch(() => "failed" as const);
    if (result !== "canceled") setStatus(result === "saved" ? messages.exportSaved : messages.exportFailed);
    setExporting(false);
  }

  const messageList = snapshot?.messages ?? [];
  const latestUser = messageList.find((message) => message.id === latest?.userMessageId);
  const canRetry = latest && ["failed", "canceled", "interrupted"].includes(latest.status);
  return (
    <div className="conversation" data-testid="conversation">
      <div className="conversation-scroll" ref={timeline} onScroll={(event) => {
        const section = event.currentTarget;
        pinned.current = section.scrollHeight - section.scrollTop - section.clientHeight < 48;
      }}>
        {children}
        <ol className="conversation-messages" data-testid="conversation-messages">
          {messageList.map((message) => {
            const run = message.role === "assistant" ? runs.find((item) => item.id === message.runId) : undefined;
            if (run?.status === "running" && !message.text) return null;
            return (
              <li key={message.id} className="conversation-message" data-role={message.role}>
                <p className="message-sender">{message.role === "user" ? messages.you : messages.brand}</p>
                {message.text && <p className="message-text">{message.text}</p>}
                {run?.failure && <p className="conversation-feedback">{messages.modelFailures[run.failure]}</p>}
                {run && run.status !== "running" && run.status !== "completed" && (
                  <p className="conversation-feedback">{messages.runStatus[run.status]}</p>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      <div className="composer" data-testid={sessionId ? undefined : "session-draft"}>
        {offline && (
          <div className="composer-feedback" role="status">
            <span>{offline === "legacy-runtime-active" ? messages.legacyRuntime : messages.observationLost}</span>
            <Button className="action" onClick={() => setReconnect((current) => current + 1)}>{messages.retry}</Button>
          </div>
        )}
        <div className="composer-feedback" role="status">
          {status ?? (latest?.status === "completed" || active ? latestStatus : null)}
        </div>
        <p className="sr-only" role="status">
          {canRetry && latestStatus} {latest?.failure ? messages.modelFailures[latest.failure] : null}
        </p>
        <form className="composer-form" onSubmit={(event) => { event.preventDefault(); void send(text); }}>
          <label id={textLabel} className="sr-only" htmlFor={`${textLabel}-input`}>{messages.prompt}</label>
          <textarea
            id={`${textLabel}-input`}
            data-testid="chat-prompt"
            placeholder={messages.prompt}
            rows={2}
            value={text}
            readOnly={sending}
            onChange={(event) => {
              setText(event.currentTarget.value);
              onInput(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!active) void send(text);
              }
            }}
          />
          <div className="composer-actions">
            <ModelPicker configuration={configuration} selected={selected} messages={messages} pending={changingModel}
              onChange={(model) => void choose(model)} />
            {(!selected || latest?.failure) && (
              <Button className="action" onClick={openSettings}>{messages.configureModels}</Button>
            )}
            <div className="composer-end">
              {sessionId && snapshot && (
                <Button className="action composer-export" disabled={exporting} onClick={() => void exportSession()}>
                  {messages.exportJsonl}
                </Button>
              )}
              {canRetry && latestUser && (
                <Button className="action" disabled={!canSend} onClick={() => void send(latestUser.text, latest)}>
                  {messages.retry}
                </Button>
              )}
              {active
                ? <Button className="action composer-primary" onClick={() => void stop(active)}>{messages.stop}</Button>
                : <Button className="action composer-primary" type="submit" disabled={!canSend || !text.trim()}>{messages.send}</Button>}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
