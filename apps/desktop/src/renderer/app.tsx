import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { I18nProvider } from "react-aria-components";
import type { DesktopState, WorkspaceOpenFailure } from "../shared/desktop";
import { Button, IconButton } from "./board-ui/buttons";
import { Toast, Toaster } from "./board-ui/toast";
import { AddGlyph, SettingsGlyph } from "./icons";
import { catalogs, type Messages } from "./messages";
import { ProjectRow, SessionContent, type ProjectSessions, type WorkspaceTarget } from "./session-navigation";
import { Settings, SettingsSidebar } from "./settings";
import { WorkspaceTabs, type Pane } from "./workspace-tabs";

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
  const [screen, setScreen] = useState<"workspace" | "settings">("workspace");
  const [pane, setPane] = useState<Pane>("chat");
  const [target, setTarget] = useState<WorkspaceTarget | null>(null);
  const [branches, setBranches] = useState(() => new Map<string, ProjectSessions>());
  const branchRequests = useRef(new Map<string, symbol>());
  const draftRequest = useRef<symbol | null>(null);
  const [folderFailure, setFolderFailure] = useState<WorkspaceOpenFailure | null>(null);
  const [startupError, setStartupError] = useState(startupFailed);
  const [storageWarning, setStorageWarning] = useState(initialState.storageError);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dismissedReadWarning = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsBack = useRef<HTMLButtonElement>(null);
  const workspaceFocus = useRef<"settings" | "add" | null>(null);
  const messages = catalogs[state.language];
  const platform = window.foina?.platform;

  useEffect(() => {
    document.documentElement.lang = state.language;
    document.title = messages.brand;
  }, [state.language, messages.brand]);

  useLayoutEffect(() => {
    if (screen === "settings") {
      settingsBack.current?.focus({ preventScroll: true });
    } else if (workspaceFocus.current) {
      const target = workspaceFocus.current === "settings" ? settingsButton.current : addButton.current;
      workspaceFocus.current = null;
      target?.focus({ preventScroll: true });
    }
  }, [screen]);

  function updateDesktopState(next: DesktopState) {
    setState(next);
    setStorageWarning(next.storageError === "read" && dismissedReadWarning.current ? null : next.storageError);
  }

  function dismissToast(dismiss: () => void) {
    dismiss();
    const target = screen === "settings" ? settingsBack.current : addButton.current;
    target?.focus({ preventScroll: true });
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
    } catch {
      if (isCurrent()) setBranch(id, { status: "failed" });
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
      setTarget({ kind: "draft", workspaceId: workspace.id });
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

  async function pickWorkspace(trigger: HTMLButtonElement, focusOnSuccess?: () => HTMLButtonElement | null) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    let focusTarget: () => HTMLButtonElement | null = () => trigger;
    try {
      const outcome = await window.foina.pickWorkspace();
      if (outcome.status === "canceled") return;
      setStartupError(false);
      setScreen("workspace");
      if (outcome.status === "failed") {
        setFolderFailure(outcome.reason);
        return;
      }

      updateDesktopState(outcome.state);
      const workspace = outcome.state.activeWorkspace;
      if (workspace) void loadProject(workspace.id, true);
      if (screen === "settings") workspaceFocus.current = "add";
      focusTarget = focusOnSuccess ?? focusTarget;
      setFolderFailure(null);
    } catch {
      setScreen("workspace");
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
        {screen === "settings" ? (
          <>
            <SettingsSidebar
              messages={messages}
              backRef={settingsBack}
              back={() => {
                workspaceFocus.current = "settings";
                setScreen("workspace");
              }}
            />
            <Settings
              messages={messages}
              languagePreference={state.languagePreference}
              themePreference={state.themePreference}
              busy={busy}
              changeLanguage={(preference) => void changePreference(() => window.foina.setLanguagePreference(preference))}
              changeTheme={(preference) => void changePreference(() => window.foina.setThemePreference(preference))}
            />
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
              openSettings={() => setScreen("settings")}
              addRef={addButton}
              settingsRef={settingsButton}
            />
            <main className="surface workspace" aria-labelledby={workspaceLabelId}>
              <span className="sr-only" id={workspaceLabelId}>{messages.workspace}</span>
              {target && (
                <WorkspaceTabs
                  labelId={workspaceLabelId}
                  messages={messages}
                  pane={pane}
                  setPane={setPane}
                  chatContent={(
                    <SessionContent
                      target={target}
                      messages={messages}
                      retry={(workspaceId, sessionId) => void openSession(workspaceId, sessionId)}
                    />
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
