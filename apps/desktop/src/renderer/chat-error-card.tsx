import type { ReactNode } from "react";
import { AlertGlyph } from "./icons";

export function ChatErrorCard({ message, detail, announce = true, children }: {
  message: string;
  detail?: string;
  announce?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="chat-error-card" data-testid="chat-error-card">
      <AlertGlyph />
      <div className="chat-error-content">
        <div role={announce ? "alert" : undefined}>
          <p className="chat-error-title">{message}</p>
          {detail && <p className="chat-error-detail">{detail}</p>}
        </div>
        {children && <div className="chat-error-actions">{children}</div>}
      </div>
    </div>
  );
}
