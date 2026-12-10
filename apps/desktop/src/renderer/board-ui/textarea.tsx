import { useCallback, useLayoutEffect, useRef } from "react";
import { TextArea as AriaTextArea, type TextAreaProps } from "react-aria-components";

// Adapted from https://www.boardui.com/r/textarea.json. See LICENSE.
export function Textarea({ autoResize = false, rows = 3, value, ...props }: TextAreaProps & {
  autoResize?: boolean;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fit = useCallback(() => {
    const field = textarea.current;
    if (!field) return;
    if (!autoResize) {
      field.style.height = "";
      return;
    }

    const { scrollTop } = field;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
    field.scrollTop = scrollTop;
  }, [autoResize]);

  useLayoutEffect(fit, [fit, rows, value]);
  useLayoutEffect(() => {
    const field = textarea.current;
    if (!field || !autoResize) return;

    let width = field.offsetWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (field.offsetWidth === width) return;
      width = field.offsetWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(field);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [autoResize, fit]);

  return (
    <AriaTextArea
      {...props}
      ref={textarea}
      rows={rows}
      value={value}
      onInput={(event) => {
        if (value === undefined) fit();
        props.onInput?.(event);
      }}
    />
  );
}
