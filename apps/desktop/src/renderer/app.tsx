import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { I18nProvider } from "react-aria-components";
import type { DesktopState, Workspace, WorkspaceOpenFailure, WorkspaceOpenResult } from "../shared/desktop";
import { Button, IconButton } from "./board-ui/buttons";
import { Toast, Toaster } from "./board-ui/toast";
import { Tooltip } from "./board-ui/tooltip";
import { AddGlyph, FolderGlyph, SettingsGlyph } from "./icons";
import { catalogs, type Messages } from "./messages";
import { Settings, SettingsSidebar } from "./settings";
import { WorkspaceTabs, type Pane } from "./workspace-tabs";

type ActionClick = (event: MouseEvent<HTMLButtonElement>) => void;

function ProjectRow({ workspace, active, open, busy, onOpen }: {
  workspace: Workspace;
  active: boolean;
  open: boolean;
  busy: boolean;
  onOpen: ActionClick;
}) {
  return (
    <li className="project-row">
      <Tooltip trigger={(
        <Button
          className="action project-name"
          aria-current={active ? "true" : undefined}
          aria-description={workspace.path}
          aria-disabled={busy}
          data-testid="project-row"
          data-open={open ? "true" : undefined}
          onClick={onOpen}
        >
          <span className="action-content">
            <FolderGlyph open={open} />
            <span className="project-label">{workspace.name}</span>
          </span>
        </Button>
      )}>
        {workspace.path}
      </Tooltip>
    </li>
  );
}

function Sidebar({ state, busy, messages, add, openProject, openSettings, addRef, settingsRef }: {
  state: DesktopState;
  busy: boolean;
  messages: Messages;
  add: ActionClick;
  openProject: (id: string, trigger: HTMLButtonElement) => void;
  openSettings: () => void;
  addRef: React.Ref<HTMLButtonElement>;
  settingsRef: React.Ref<HTMLButtonElement>;
}) {
  const openWorkspaceIds = new Set(state.openWorkspaces.map(({ id }) => id));
  return (
    <aside className="project-rail" aria-labelledby="projects-heading">
      <div className="rail-heading">
        <h2 id="projects-heading">{messages.projects}</h2>
        <IconButton
          className="action icon-action plus-action"
          icon={AddGlyph}
          aria-label={messages.add}
          aria-disabled={busy}
          title={messages.add}
          data-testid="sidebar-open"
          ref={addRef}
          onClick={add}
        />
      </div>
      <ul className="project-list">
        {state.recentWorkspaces.map((workspace) => (
          <ProjectRow
            key={workspace.id}
            workspace={workspace}
            active={state.activeWorkspace?.id === workspace.id}
            open={openWorkspaceIds.has(workspace.id)}
            busy={busy}
            onOpen={(event) => openProject(workspace.id, event.currentTarget)}
          />
        ))}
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
  const [state, setState] = useState(initialState);
  const [screen, setScreen] = useState<"workspace" | "settings">("workspace");
  const [workspacePanes, setWorkspacePanes] = useState(() => new Map<string, Pane>());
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
  const activeWorkspace = state.activeWorkspace;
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

  async function openWorkspace(
    request: () => Promise<WorkspaceOpenResult>,
    trigger: HTMLButtonElement,
    focusOnSuccess?: () => HTMLButtonElement | null,
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    let focusTarget: () => HTMLButtonElement | null = () => trigger;
    try {
      const outcome = await request();
      if (outcome.status === "canceled") return;
      setStartupError(false);
      setScreen("workspace");
      if (outcome.status === "failed") {
        setFolderFailure(outcome.reason);
        return;
      }

      updateDesktopState(outcome.state);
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

  function pickWorkspace(event: MouseEvent<HTMLButtonElement>) {
    void openWorkspace(() => window.foina.pickWorkspace(), event.currentTarget);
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
              messages={messages}
              busy={busy}
              add={pickWorkspace}
              openProject={(id, trigger) => void openWorkspace(() => window.foina.openWorkspace(id), trigger)}
              openSettings={() => setScreen("settings")}
              addRef={addButton}
              settingsRef={settingsButton}
            />
            <main className="surface workspace" aria-label={messages.workspace}>
              {activeWorkspace && (
                <WorkspaceTabs
                  key={activeWorkspace.id}
                  messages={messages}
                  pane={workspacePanes.get(activeWorkspace.id) ?? "chat"}
                  setPane={(pane) => setWorkspacePanes((previous) => new Map(previous).set(activeWorkspace.id, pane))}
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
                  void openWorkspace(() => window.foina.pickWorkspace(), event.currentTarget, () => addButton.current);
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
