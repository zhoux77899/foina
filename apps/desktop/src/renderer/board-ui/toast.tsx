import { useId, type ReactNode } from "react";
import { AlertGlyph, DismissGlyph } from "../icons";
import { IconButton } from "./buttons";

// Adapted from https://www.boardui.com/r/toast.json and
// https://www.boardui.com/r/notification.json. See LICENSE.
export function Toaster({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <>
      <span id={labelId} hidden>{label}</span>
      <div className="toast-viewport" role="region" aria-labelledby={labelId} data-testid="toast-region">
        {children}
      </div>
    </>
  );
}

export function Toast({ title, description, action, closeLabel, onDismiss, testId, urgent = false }: {
  title: string;
  description?: string;
  action?: ReactNode;
  closeLabel: string;
  onDismiss: () => void;
  testId?: string;
  urgent?: boolean;
}) {
  return (
    <div className="toast-card" data-testid={testId}>
      <AlertGlyph />
      <div className="toast-content">
        <div role={urgent ? "alert" : "status"}>
          <p>{title}</p>
          {description && <p className="toast-description">{description}</p>}
        </div>
        {action && <div className="toast-actions">{action}</div>}
      </div>
      <IconButton
        icon={DismissGlyph}
        className="action icon-action toast-dismiss"
        label={closeLabel}
        data-testid="dismiss-toast"
        onClick={onDismiss}
      />
    </div>
  );
}
