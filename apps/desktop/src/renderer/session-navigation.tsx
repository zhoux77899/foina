import { useId, useRef } from "react";
import type { SessionSummary, Workspace, WorkspaceOpenFailure } from "../shared/desktop";
import { Button, IconButton } from "./board-ui/buttons";
import { Tooltip } from "./board-ui/tooltip";
import { ChatErrorCard } from "./chat-error-card";
import { AddGlyph, FolderGlyph } from "./icons";
import type { Messages } from "./messages";

export type ProjectSessions =
  | { status: "opening" | "loading" }
  | { status: "failed"; legacy?: boolean }
  | { status: "folder-failed"; reason: WorkspaceOpenFailure }
  | { status: "ready"; sessions: SessionSummary[] };

export type WorkspaceTarget =
  | { kind: "draft"; workspaceId: string; draftId: string }
  | {
      kind: "session";
      workspaceId: string;
      sessionId: string;
      details: { status: "loading" | "failed" } | { status: "ready"; session: SessionSummary };
    };

export function ProjectRow({ workspace, branch, selectedSessionId, messages, toggle, retry, draft, select }: {
  workspace: Workspace;
  branch: ProjectSessions | undefined;
  selectedSessionId?: string;
  messages: Messages;
  toggle: () => void;
  retry: () => void;
  draft: () => void;
  select: (sessionId: string) => void;
}) {
  const branchId = useId();
  const branchLabelId = useId();
  const disclosureButton = useRef<HTMLButtonElement>(null);
  const expanded = branch !== undefined;
  const loading = branch?.status === "opening" || branch?.status === "loading";
  const error = branch?.status === "folder-failed" ? messages.folderFailures[branch.reason]
    : branch?.status === "failed" ? (branch.legacy ? messages.legacyRuntime : messages.chatListError) : null;

  return (
    <li className="project-row">
      <div className="rail-action-row">
        <Tooltip offset={32} trigger={(
          <Button
            className="action project-name"
            aria-expanded={expanded}
            aria-controls={branchId}
            aria-description={workspace.path}
            data-testid="project-row"
            data-open={expanded ? "true" : undefined}
            ref={disclosureButton}
            onClick={toggle}
          >
            <span className="action-content">
              <FolderGlyph open={expanded} />
              <span className="project-label">{workspace.name}</span>
            </span>
          </Button>
        )}>
          {workspace.path}
        </Tooltip>
        <IconButton
          className="action icon-action plus-action"
          icon={AddGlyph}
          label={messages.newChat}
          data-testid="new-session"
          disabled={branch?.status === "opening" || branch?.status === "folder-failed"}
          onClick={draft}
        />
      </div>
      <div
        id={branchId}
        className="project-sessions"
        role="group"
        aria-labelledby={branchLabelId}
        data-testid={expanded ? "project-sessions" : undefined}
        hidden={!expanded}
      >
        {expanded && (
          <>
            <span id={branchLabelId} hidden>{messages.projectChats(workspace.name)}</span>
            {loading && <p className="project-feedback" role="status">{messages.loadingChats}</p>}
            {error && (
              <div className="project-feedback">
                <p role="alert" data-testid="session-list-error">{error}</p>
                <Button className="action" data-testid="retry-session-list" onClick={() => {
                  disclosureButton.current?.focus({ preventScroll: true });
                  retry();
                }}>
                  {messages.retry}
                </Button>
              </div>
            )}
            {branch.status === "ready" && branch.sessions.length > 0 && (
              <ul className="session-list">
                {branch.sessions.map((session) => (
                  <li key={session.id}>
                    <Button
                      className="action session-row"
                      aria-current={selectedSessionId === session.id ? "true" : undefined}
                      data-testid="session-row"
                      onClick={() => select(session.id)}
                    >
                      <span className="project-label">{session.title}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export function SessionContent({ target, messages, retry }: {
  target: WorkspaceTarget;
  messages: Messages;
  retry: (workspaceId: string, sessionId: string) => void;
}) {
  if (target.kind === "draft") return null;

  switch (target.details.status) {
    case "ready":
      return (
        <div className="chat-heading" data-testid="session-details">
          <h1>{target.details.session.title}</h1>
        </div>
      );
    case "failed":
      return (
        <div className="session-details session-open-error">
          <ChatErrorCard message={messages.chatOpenError}>
            <Button className="action" onClick={() => retry(target.workspaceId, target.sessionId)}>
              {messages.retry}
            </Button>
          </ChatErrorCard>
        </div>
      );
    case "loading":
      return <p className="session-details session-feedback" role="status">{messages.openingChat}</p>;
  }
}
