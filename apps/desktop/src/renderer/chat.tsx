import { useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { ConversationSnapshot, ConversationUpdate, ModelConfiguration, ModelRef, Run } from "../../../../packages/runtime/src/conversation";
import type { SessionSummary } from "../shared/desktop";
import { Button, IconButton } from "./board-ui/buttons";
import { Textarea } from "./board-ui/textarea";
import { ChatErrorCard } from "./chat-error-card";
import { SendGlyph, StopGlyph } from "./icons";
import type { Messages } from "./messages";
import { modelKey, ModelPicker } from "./model-picker";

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
  onAccepted, onTitle, openSettings, settingsShortcutRef, refreshModels,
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
  settingsShortcutRef?: Ref<HTMLButtonElement>;
  refreshModels: () => void;
}) {
  const textLabel = useId();
  const [text, setText] = useState(initialText);
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [draftModel, setDraftModel] = useState<ModelRef | undefined>();
  const [sending, setSending] = useState(false);
  const [changingModel, setChangingModel] = useState(false);
  const [notice, setNotice] = useState<{ kind: "error" | "status"; message: string } | null>(null);
  const [offline, setOffline] = useState<"unavailable" | "legacy-runtime-active" | null>(null);
  const [reconnect, setReconnect] = useState(0);
  const request = useRef<{ id: string; text: string; retryRunId?: string; modelKey: string | null } | undefined>(undefined);
  const pending = useRef(false);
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
      setDraftModel(model);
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
    if (!canSend || !prompt.trim() || pending.current) return;
    pending.current = true;
    setNotice(null);
    setSending(true);
    const selectedModelKey = modelKey(selected);
    if (!request.current || request.current.text !== prompt || request.current.retryRunId !== retry?.id
      || request.current.modelKey !== selectedModelKey) {
      request.current = { id: crypto.randomUUID(), text: prompt, retryRunId: retry?.id, modelKey: selectedModelKey };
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
        setNotice(result.status === "busy" ? { kind: "status", message: messages.runBusy }
          : { kind: "error", message: messages.modelFailures[result.reason] });
      }
    } catch {
      setNotice({ kind: "error", message: messages.submitFailed });
    } finally {
      pending.current = false;
      setSending(false);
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
  const latestUser = messageList.find((message) => message.id === latest?.userMessageId);
  const canRetry = latest && latest.status !== "completed" && latest.status !== "running";
  const composerStatus = notice?.kind === "status" ? notice.message : active && !notice ? messages.runStatus.running : null;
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
            if (run?.status === "running" && !message.text) return null;
            return (
              <li key={message.id} className="conversation-message" data-role={message.role}>
                <span className="sr-only">{message.role === "user" ? messages.userMessage : messages.assistantMessage}</span>
                {message.text && <p className="message-text">{message.text}</p>}
                {(run?.status === "failed" || run?.status === "interrupted") && (
                  <ChatErrorCard message={messages.runStatus[run.status]} announce={run.id === latest?.id}
                    detail={run.failure ? messages.modelFailures[run.failure] : undefined} />
                )}
                {run?.status === "canceled" && (
                  <p className="conversation-feedback" role={run.id === latest?.id ? "status" : undefined}>
                    {messages.runStatus.canceled}
                  </p>
                )}
              </li>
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
            {(!selected || latest?.failure) && (
              <Button className="action" ref={settingsShortcutRef} onClick={openSettings}>{messages.configureModels}</Button>
            )}
            {canRetry && latestUser && (
              <Button className="action" disabled={!canSend} onClick={() => void send(latestUser.text, latest)}>
                {messages.retry}
              </Button>
            )}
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
