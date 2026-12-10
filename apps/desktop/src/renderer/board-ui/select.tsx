import type { ReactNode } from "react";
import {
  Button as AriaButton,
  ListBox as AriaListBox,
  ListBoxItem as AriaListBoxItem,
  Popover as AriaPopover,
  Select as AriaSelect,
  SelectValue as AriaSelectValue,
} from "react-aria-components";
import type { ListBoxItemProps, SelectProps } from "react-aria-components";
import { twMerge } from "tailwind-merge";
import { DownGlyph } from "../icons";

// Adapted from https://www.boardui.com/r/select.json. See LICENSE.
// Settings options fit in a compact popover without a scroll fade.
export function Select({ children, triggerTestId, pending, popoverClassName, showChevron = true,
  ...props }: Omit<SelectProps<object>, "children"> & {
  children: ReactNode;
  triggerTestId: string;
  pending: boolean;
  popoverClassName?: string;
  showChevron?: boolean;
}) {
  return (
    <AriaSelect className="setting-select" {...props}>
      <AriaButton className="setting-select-trigger" data-testid={triggerTestId} isPending={pending}>
        <AriaSelectValue className="setting-select-value" />
        {showChevron && <DownGlyph />}
      </AriaButton>
      <AriaPopover className={twMerge("setting-select-menu", popoverClassName)}
        placement="bottom end" offset={4}>
        <AriaListBox className="setting-select-options">{children}</AriaListBox>
      </AriaPopover>
    </AriaSelect>
  );
}

export function SelectItem(props: ListBoxItemProps) {
  return <AriaListBoxItem className="setting-select-option" {...props} />;
}
