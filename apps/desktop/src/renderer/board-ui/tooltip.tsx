import type { ComponentProps, ReactNode } from "react";
import { Focusable, Tooltip as AriaTooltip, TooltipTrigger } from "react-aria-components";

// Adapted from https://www.boardui.com/r/tooltip.json. See LICENSE.
export function Tooltip({ trigger, children, offset = 8 }: {
  trigger: ComponentProps<typeof Focusable>["children"];
  children: ReactNode;
  offset?: number;
}) {
  return (
    <TooltipTrigger delay={350} closeDelay={0}>
      <Focusable>{trigger}</Focusable>
      <AriaTooltip className="tooltip" placement="right" offset={offset}>
        {children}
      </AriaTooltip>
    </TooltipTrigger>
  );
}
