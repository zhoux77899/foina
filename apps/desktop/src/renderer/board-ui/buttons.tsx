import { twMerge } from "tailwind-merge";
import type { ButtonHTMLAttributes, ComponentType, ReactNode, Ref } from "react";
import { Tooltip } from "./tooltip";

// Adapted from https://www.boardui.com/r/button.json and
// https://www.boardui.com/r/icon-button.json. See LICENSE.
type IconComponent = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

interface BoardButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ children, className, type = "button", ref, ...props }: BoardButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={twMerge("board-button inline-flex items-center justify-center whitespace-nowrap select-none cursor-pointer", className)}
      {...props}
    >
      {children != null && <span className="board-button-label inline-flex items-center justify-center">{children}</span>}
    </button>
  );
}

interface IconButtonProps extends Omit<BoardButtonProps, "children" | "aria-label"> {
  icon: IconComponent;
  label: string;
}

export function IconButton({ icon: Icon, label, className, type = "button", ref, ...props }: IconButtonProps) {
  return (
    <Tooltip trigger={(
      <button
        ref={ref}
        type={type}
        className={twMerge("relative inline-flex shrink-0 items-center justify-center select-none cursor-pointer", className)}
        {...props}
      >
        <Icon className="shrink-0" aria-hidden />
        <span className="sr-only">{label}</span>
      </button>
    )}>
      {label}
    </Tooltip>
  );
}
