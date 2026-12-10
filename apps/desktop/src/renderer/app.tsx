import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { I18nProvider } from "react-aria-components";
import type { ModelConfiguration, ModelRef, SubmitResult } from "../../../../packages/runtime/src/conversation";
import type { DesktopBridge, DesktopState, SessionSummary, WorkspaceOpenFailure } from "../shared/desktop";
import { Conversation, type ChatComposer } from "./chat";
import { Button, IconButton } from "./board-ui/buttons";
import { Toast, Toaster } from "./board-ui/toast";
import { AddGlyph, SettingsGlyph } from "./icons";
import { catalogs, type Messages } from "./messages";
import { modelKey } from "./model-picker";
import { ModelSettings } from "./model-settings";
import { ProjectRow, SessionContent, type ProjectSessions, type WorkspaceTarget } from "./session-navigation";
import { Settings, SettingsSidebar, type SettingsPage } from "./settings";
import { WorkspaceTabs, type Pane } from "./workspace-tabs";

type ChatPrompt = Omit<Parameters<DesktopBridge["submitPrompt"]>[0], "requestId"> & { model: ModelRef };
type ChatRequest = { id: string; text: string; retryRunId?: string; modelKey: string | null; sending: boolean };
const emptyComposer: ChatComposer = { text: "" };

function Sidebar({ state, branches, target, busy, messages, add, toggleProject, retryProject, draft, select,
  openSettings, addRef, settingsRef }: {
  state: DesktopState;
  branches: ReadonlyMap<string, ProjectSessions>;
  target: WorkspaceTarget | null;
  busy: boolean;
  messages: Messages;
  add: (trigger: HTMLButtonElement) => void;
  toggleProject: (workspaceId: string) => void;
  retryProject: (workspaceId: string, alreadyOpen: boolean) => void;
  draft: (workspaceId: string) => void;
  select: (workspaceId: string, sessionId: string) => void;
  openSettings: () => void;
  addRef: React.Ref<HTMLButtonElement>;
  settingsRef: React.Ref<HTMLButtonElement>;
}) {
  return (
    <aside className="project-rail" aria-labelledby="projects-heading">
      <div className="rail-heading">
        <div className="rail-action-row">
          <h2 id="projects-heading">{messages.projects}</h2>
          <IconButton
            className="action icon-action plus-action"
            icon={AddGlyph}
            label={messages.add}
            aria-disabled={busy}
            data-testid="sidebar-open"
            ref={addRef}
            onClick={(event) => add(event.currentTarget)}
          />
        </div>
      </div>
      <ul className="project-list">
        {state.recentWorkspaces.map((workspace) => {
          const branch = branches.get(workspace.id);
          const selectedSessionId = target?.kind === "session" && target.workspaceId === workspace.id
            ? target.sessionId : undefined;
          return (
            <ProjectRow
              key={workspace.id}
              workspace={workspace}
              branch={branch}
              selectedSessionId={selectedSessionId}
              messages={messages}
              toggle={() => toggleProject(workspace.id)}
              retry={() => retryProject(workspace.id, branch?.status === "failed")}
              draft={() => draft(workspace.id)}
              select={(sessionId) => select(workspace.id, sessionId)}
            />
          );
        })}
      </ul>
      <div className="rail-bottom">
        <Button
          className="action settings-action"
          ref={settingsRef}
          data-testid="settings-open"
          onClick={openSettings}
        >
          <span className="action-content"><SettingsGlyph />{messages.settings}</span>
        </Button>
      </div>
    </aside>
  );
}

export function App({ initialState, startupFailed = false }: { initialState: DesktopState; startupFailed?: boolean }) {
  const workspaceLabelId = useId();
  const [state, setState] = useState(initialState);
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(null);
  const [pane, setPane] = useState<Pane>("chat");
  const [target, setTarget] = useState<WorkspaceTarget | null>(null);
  const [branches, setBranches] = useState(() => new Map<string, ProjectSessions>());
  const branchRequests = useRef(new Map<string, symbol>());
  const [chatComposers, setChatComposers] = useState(() => new Map<string, ChatComposer>());
  const chatRequests = useRef(new Map<string, ChatRequest>());
  const titleWatches = useRef(new Map<string, () => void>());
  const draftRequest = useRef<symbol | null>(null);
  const [folderFailure, setFolderFailure] = useState<WorkspaceOpenFailure | null>(null);
  const [startupError, setStartupError] = useState(startupFailed);
  const [storageWarning, setStorageWarning] = useState(initialState.storageError);
  const [busy, setBusy] = useState(false);
  const [modelConfiguration, setModelConfiguration] = useState<ModelConfiguration | null>(null);
  const [modelLoadError, setModelLoadError] = useState(false);
  const modelRequest = useRef(0);
  const pending = useRef(false);
  const dismissedReadWarning = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const modelSettingsShortcut = useRef<HTMLButtonElement>(null);
  const settingsBack = useRef<HTMLButtonElement>(null);
  const workspaceFocus = useRef<"settings" | "model-settings" | "add" | null>(null);
  const messages = catalogs[state.language];
  const platform = window.foina?.platform;
  const inSettings = settingsPage !== null;
  const modelSurface = settingsPage ?? target?.kind;
  const conversationKey = target?.kind === "draft" ? target.draftId : target?.sessionId;

  const updateModels = useCallback((configuration: ModelConfiguration) => {
    modelRequest.current++;
    setModelLoadError(false);
    setModelConfiguration(configuration);
  }, []);

  const refreshModels = useCallback(() => {
    const request = ++modelRequest.current;
    void window.foina.modelCommand({ action: "configuration" }).then((result) => {
      if (request !== modelRequest.current) return;
      if (result.status === "configuration") updateModels(result.configuration);
      else setModelLoadError(true);
    }).catch(() => {
      if (request === modelRequest.current) setModelLoadError(true);
    });
  }, [updateModels]);

  useEffect(() => {
    if (modelSurface && modelSurface !== "general") refreshModels();
  }, [modelSurface, refreshModels]);

  useEffect(() => {
    const watches = titleWatches.current;
    return () => {
      for (const stop of watches.values()) stop();
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = state.language;
    document.title = messages.brand;
  }, [state.language, messages.brand]);

  useLayoutEffect(() => {
    if (inSettings) {
      settingsBack.current?.focus({ preventScroll: true });
    } else if (workspaceFocus.current) {
      const focus = {
        add: addButton.current,
        settings: settingsButton.current,
        "model-settings": modelSettingsShortcut.current ?? settingsButton.current,
      }[workspaceFocus.current];
      workspaceFocus.current = null;
      focus?.focus({ preventScroll: true });
    }
  }, [inSettings]);

  function updateDesktopState(next: DesktopState) {
    setState(next);
    setStorageWarning(next.storageError === "read" && dismissedReadWarning.current ? null : next.storageError);
  }

  function dismissToast(dismiss: () => void) {
    dismiss();
    const target = inSettings ? settingsBack.current : addButton.current;
    target?.focus({ preventScroll: true });
  }

  function openSettings(page: SettingsPage) {
    workspaceFocus.current = page === "general" ? "settings" : "model-settings";
    setSettingsPage(page);
  }

  function updateComposer(key: string, update: (composer: ChatComposer) => ChatComposer) {
    setChatComposers((previous) => {
      const composer = update(previous.get(key) ?? emptyComposer);
      const next = new Map(previous);
      if (composer.text || composer.draftModel || composer.sending) next.set(key, composer);
      else next.delete(key);
      return next;
    });
  }

  async function submitChatPrompt(key: string, input: ChatPrompt) {
    const previous = chatRequests.current.get(key);
    if (previous?.sending) return;

    const { text, retryRunId, model, sessionId } = input;
    const keyForModel = modelKey(model);
    const id = previous?.text === text && previous.retryRunId === retryRunId && previous.modelKey === keyForModel
      ? previous.id : crypto.randomUUID();
    const request = { id, text, retryRunId, modelKey: keyForModel, sending: true };
    chatRequests.current.set(key, request);
    updateComposer(key, (composer) => ({ ...composer, draftModel: sessionId ? undefined : model, sending: true }));

    let result: SubmitResult | undefined;
    try {
      result = await window.foina.submitPrompt({ ...input, requestId: id });
      chatRequests.current.delete(key);
      return result;
    } finally {
      request.sending = false;
      const accepted = result?.status === "accepted";
      updateComposer(key, (composer) => ({
        text: accepted && !retryRunId && composer.text === text ? "" : composer.text,
        draftModel: accepted && !sessionId ? undefined : composer.draftModel,
        sending: false,
      }));
    }
  }

  function setBranch(workspaceId: string, branch?: ProjectSessions) {
    setBranches((previous) => {
      const next = new Map(previous);
      if (branch) next.set(workspaceId, branch);
      else next.delete(workspaceId);
      return next;
    });
  }

  async function loadProject(workspaceId: string, alreadyOpen = false) {
    let id = workspaceId;
    const request = Symbol();
    const isCurrent = () => branchRequests.current.get(id) === request;
    branchRequests.current.set(id, request);

    if (!alreadyOpen) {
      setBranch(id, { status: "opening" });
      try {
        const outcome = await window.foina.openWorkspace(id);
        if (outcome.status !== "opened") {
          if (isCurrent()) {
            setBranch(id, { status: "folder-failed", reason: outcome.status === "failed" ? outcome.reason : "unknown" });
          }
          return;
        }

        updateDesktopState(outcome.state);
        const workspace = outcome.state.activeWorkspace;
        if (!workspace) {
          if (isCurrent()) setBranch(id, { status: "folder-failed", reason: "unknown-workspace" });
          return;
        }
        if (workspace.id !== workspaceId) {
          setTarget((current) => current?.workspaceId === workspaceId ? { ...current, workspaceId: workspace.id } : current);
          if (!isCurrent()) return;
          branchRequests.current.delete(id);
          setBranch(id);
          id = workspace.id;
          if (branchRequests.current.has(id)) return;
          branchRequests.current.set(id, request);
        }
      } catch {
        if (isCurrent()) setBranch(id, { status: "folder-failed", reason: "unknown" });
        return;
      }
    }

    if (!isCurrent()) return;
    setBranch(id, { status: "loading" });
    try {
      const sessions = await window.foina.listSessions(id);
      if (isCurrent()) setBranch(id, { status: "ready", sessions });
    } catch (error) {
      if (isCurrent()) setBranch(id, { status: "failed", legacy: error instanceof Error
        && error.message.includes("legacy-runtime-active") });
    }
  }

  function toggleProject(workspaceId: string) {
    if (branchRequests.current.delete(workspaceId)) {
      setBranch(workspaceId);
    } else {
      void loadProject(workspaceId);
    }
  }

  async function openDraft(workspaceId: string) {
    const request = Symbol();
    draftRequest.current = request;
    try {
      const outcome = await window.foina.openWorkspace(workspaceId);
      if (outcome.status === "opened") updateDesktopState(outcome.state);
      if (draftRequest.current !== request || outcome.status === "canceled") return;
      if (outcome.status === "failed") {
        setFolderFailure(outcome.reason);
        return;
      }

      const workspace = outcome.state.activeWorkspace;
      if (!workspace) return;

      setFolderFailure(null);
      setTarget({ kind: "draft", workspaceId: workspace.id, draftId: crypto.randomUUID() });
      setPane("chat");
    } catch {
      if (draftRequest.current === request) setFolderFailure("unknown");
    }
  }

  async function openSession(workspaceId: string, sessionId: string) {
    draftRequest.current = null;
    const loading = { status: "loading" } as const;
    setTarget({ kind: "session", workspaceId, sessionId, details: loading });
    setPane("chat");

    function updateDetails(details: Extract<WorkspaceTarget, { kind: "session" }>["details"]) {
      setTarget((current) => current?.kind === "session" && current.details === loading ? { ...current, details } : current);
    }

    try {
      const session = await window.foina.openSession(workspaceId, sessionId);
      updateDetails({ status: "ready", session });
    } catch {
      updateDetails({ status: "failed" });
    }
  }

  function acceptDraft(draft: Extract<WorkspaceTarget, { kind: "draft" }>, session: SessionSummary) {
    const { workspaceId } = draft;
    branchRequests.current.set(workspaceId, Symbol());
    setBranches((previous) => {
      const existing = previous.get(workspaceId);
      const sessions = existing?.status === "ready" ? existing.sessions : [];
      return new Map(previous).set(workspaceId, {
        status: "ready", sessions: [session, ...sessions.filter((item) => item.id !== session.id)],
      });
    });
    setTarget((current) => current?.kind === "draft" && current.draftId === draft.draftId
      ? { kind: "session", workspaceId, sessionId: session.id, details: { status: "ready", session } } : current);
    watchGeneratedTitle(workspaceId, session);
    void window.foina.listSessions(workspaceId).then((sessions) => {
      setBranches((previous) => {
        const branch = previous.get(workspaceId);
        if (branch?.status !== "ready") return previous;
        const currentSession = branch.sessions.find(({ id }) => id === session.id);
        return new Map(previous).set(workspaceId, {
          status: "ready",
          sessions: sessions.map((row) => row.id === session.id && currentSession?.title !== session.title
            ? currentSession ?? row : row),
        });
      });
    }).catch(() => undefined);
  }

  function watchGeneratedTitle(workspaceId: string, session: SessionSummary) {
    const observationId = crypto.randomUUID();
    const unlisten = window.foina.onConversation((event) => {
      if (event.observationId !== observationId) return;
      if ("error" in event) {
        stop();
        return;
      }
      const update = event.update;
      const title = update.type === "title" ? update.title
        : update.type === "snapshot" ? update.snapshot.session.title : undefined;
      if (title && title !== session.title) {
        updateSessionTitle(workspaceId, session.id, title);
        stop();
      }
    });
    const timeout = setTimeout(stop, 23_000);
    titleWatches.current.set(observationId, stop);
    void window.foina.startObservation(workspaceId, session.id, observationId).catch(stop);

    function stop() {
      if (!titleWatches.current.delete(observationId)) return;
      clearTimeout(timeout);
      unlisten();
      void window.foina.stopObservation(observationId).catch(() => undefined);
    }
  }

  function updateSessionTitle(workspaceId: string, sessionId: string, title: string) {
    setBranches((previous) => {
      const branch = previous.get(workspaceId);
      if (branch?.status !== "ready" || !branch.sessions.some((session) => session.id === sessionId
        && session.title !== title)) return previous;
      return new Map(previous).set(workspaceId, {
        status: "ready",
        sessions: branch.sessions.map((session) => session.id === sessionId ? { ...session, title } : session),
      });
    });
    setTarget((current) => {
      if (current?.kind !== "session" || current.sessionId !== sessionId || current.details.status !== "ready"
        || current.details.session.title === title) return current;
      return { ...current, details: { status: "ready", session: { ...current.details.session, title } } };
    });
  }

  async function pickWorkspace(trigger: HTMLButtonElement, focusOnSuccess?: () => HTMLButtonElement | null) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    let focusTarget: () => HTMLButtonElement | null = () => trigger;
    try {
      const outcome = await window.foina.pickWorkspace();
      if (outcome.status === "canceled") return;
      setStartupError(false);
      setSettingsPage(null);
      if (outcome.status === "failed") {
        setFolderFailure(outcome.reason);
        return;
      }

      updateDesktopState(outcome.state);
      const workspace = outcome.state.activeWorkspace;
      if (workspace) void loadProject(workspace.id, true);
      if (inSettings) workspaceFocus.current = "add";
      focusTarget = focusOnSuccess ?? focusTarget;
      setFolderFailure(null);
    } catch {
      setSettingsPage(null);
      setFolderFailure("unknown");
    } finally {
      pending.current = false;
      setBusy(false);
      requestAnimationFrame(() => {
        const target = focusTarget();
        (target?.isConnected ? target : addButton.current)?.focus({ preventScroll: true });
      });
    }
  }

  async function changePreference(update: () => Promise<DesktopState>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      updateDesktopState(await update());
    } catch {
      setStorageWarning("write");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <I18nProvider locale={state.language}>
      <div className="shell" data-platform={platform}>
        <header className="window-bar">
          <div className="brand"><span className="brand-mark" aria-hidden="true" />{messages.brand}</div>
        </header>
        {settingsPage ? (
          <>
            <SettingsSidebar
              messages={messages}
              page={settingsPage}
              selectPage={setSettingsPage}
              backRef={settingsBack}
              back={() => setSettingsPage(null)}
            />
            <Settings
              messages={messages}
              page={settingsPage}
              languagePreference={state.languagePreference}
              themePreference={state.themePreference}
              busy={busy}
              changeLanguage={(preference) => void changePreference(() => window.foina.setLanguagePreference(preference))}
              changeTheme={(preference) => void changePreference(() => window.foina.setThemePreference(preference))}
            >
              <ModelSettings configuration={modelConfiguration} loadError={modelLoadError}
                onConfiguration={updateModels} reload={refreshModels} messages={messages} />
            </Settings>
          </>
        ) : (
          <>
            <Sidebar
              state={state}
              branches={branches}
              target={target}
              messages={messages}
              busy={busy}
              add={(trigger) => void pickWorkspace(trigger)}
              toggleProject={toggleProject}
              retryProject={(id, alreadyOpen) => void loadProject(id, alreadyOpen)}
              draft={(workspaceId) => void openDraft(workspaceId)}
              select={(workspaceId, sessionId) => void openSession(workspaceId, sessionId)}
              openSettings={() => openSettings("general")}
              addRef={addButton}
              settingsRef={settingsButton}
            />
            <main className="surface workspace" aria-labelledby={workspaceLabelId}>
              <span className="sr-only" id={workspaceLabelId}>{messages.workspace}</span>
              {target && conversationKey && (
                <WorkspaceTabs
                  labelId={workspaceLabelId}
                  messages={messages}
                  pane={pane}
                  setPane={setPane}
                  chatContent={(
                    target.kind === "session" && target.details.status !== "ready" ? (
                      <SessionContent target={target} messages={messages}
                        retry={(workspaceId, sessionId) => void openSession(workspaceId, sessionId)} />
                    ) : (
                      <Conversation
                        key={conversationKey}
                        workspaceId={target.workspaceId}
                        sessionId={target.kind === "session" ? target.sessionId : undefined}
                        configuration={modelConfiguration}
                        messages={messages}
                        composerState={chatComposers.get(conversationKey) ?? emptyComposer}
                        onInput={(text) => updateComposer(conversationKey, (composer) => ({ ...composer, text }))}
                        onDraftModel={(draftModel) => updateComposer(conversationKey, (composer) => ({ ...composer, draftModel }))}
                        submitPrompt={(text, model, retryRunId) => submitChatPrompt(conversationKey, {
                          workspaceId: target.workspaceId, sessionId: target.kind === "session" ? target.sessionId : undefined,
                          text, model, retryRunId,
                        })}
                        refreshModels={refreshModels}
                        onAccepted={(session) => { if (target.kind === "draft") acceptDraft(target, session); }}
                        onTitle={(title) => {
                          if (target.kind === "session") updateSessionTitle(target.workspaceId, target.sessionId, title);
                        }}
                        openSettings={() => openSettings("model-providers")}
                        settingsShortcutRef={modelSettingsShortcut}
                      >
                        <SessionContent target={target} messages={messages}
                          retry={(workspaceId, sessionId) => void openSession(workspaceId, sessionId)} />
                      </Conversation>
                    )
                  )}
                />
              )}
            </main>
          </>
        )}
        <Toaster label={messages.notifications}>
          {startupError && (
            <Toast title={messages.startupError} closeLabel={messages.dismissNotification}
              onDismiss={() => dismissToast(() => setStartupError(false))} />
          )}
          {storageWarning && (
            <Toast title={messages.storageFailures[storageWarning]} closeLabel={messages.dismissNotification}
              onDismiss={() => dismissToast(() => {
                if (storageWarning === "read") dismissedReadWarning.current = true;
                setStorageWarning(null);
              })} />
          )}
          {folderFailure && (
            <Toast
              title={messages.folderError}
              description={messages.folderFailures[folderFailure]}
              closeLabel={messages.dismissNotification}
              onDismiss={() => dismissToast(() => setFolderFailure(null))}
              urgent
              testId="folder-error"
              action={(
                <Button className="action" aria-disabled={busy} data-testid="retry-picker" onClick={(event) => {
                  void pickWorkspace(event.currentTarget, () => addButton.current);
                }}>
                  {messages.retry}
                </Button>
              )}
            />
          )}
        </Toaster>
      </div>
    </I18nProvider>
  );
}
