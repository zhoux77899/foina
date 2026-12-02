import type { ReactNode, Ref } from "react";
import {
  Tab as AriaTab,
  TabList as AriaTabList,
  TabPanel as AriaTabPanel,
  Tabs as AriaTabs,
} from "react-aria-components";
import type { TabListProps, TabPanelProps, TabProps, TabsProps } from "react-aria-components";
import { twMerge } from "tailwind-merge";

// Adapted from https://www.boardui.com/r/tabs.json. See LICENSE.
// The desktop renderer draws the selected outline separately from the tab controls.
export function Tabs({ className, ref, ...props }: TabsProps & { ref?: Ref<HTMLDivElement> }) {
  return (
    <AriaTabs
      ref={ref}
      {...props}
      className={(state) => twMerge(
        "flex w-full flex-col",
        state.orientation === "vertical" && "flex-row",
        typeof className === "function" ? className(state) : className,
      )}
    />
  );
}

export function TabList<T extends object>({ className, ref, ...props }: TabListProps<T> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <AriaTabList
      ref={ref}
      {...props}
      className={(state) => twMerge("flex w-full items-center", typeof className === "function" ? className(state) : className)}
    />
  );
}

export function Tab({ className, children, ref, ...props }: Omit<TabProps, "children"> & {
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <AriaTab
      ref={ref}
      {...props}
      className={(state) => twMerge(
        "relative inline-flex cursor-pointer items-center whitespace-nowrap",
        state.isDisabled && "cursor-not-allowed opacity-50",
        typeof className === "function" ? className(state) : className,
      )}
    >
      <span className="inline-flex items-center">{children}</span>
    </AriaTab>
  );
}

export function TabPanel({ className, ref, ...props }: TabPanelProps & { ref?: Ref<HTMLDivElement> }) {
  return (
    <AriaTabPanel
      ref={ref}
      {...props}
      className={(state) => twMerge("outline-none", typeof className === "function" ? className(state) : className)}
    />
  );
}
