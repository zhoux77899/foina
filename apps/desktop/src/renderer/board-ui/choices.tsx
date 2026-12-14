import type { ReactNode } from "react";
import { Checkbox, CheckboxGroup, Radio, RadioGroup } from "react-aria-components";

// Adapted from https://www.boardui.com/r/radio.json and
// https://www.boardui.com/r/checkbox.json. See LICENSE.
export function Choices({ labelledBy, multiple, items, disabled, selected, onChange }: {
  labelledBy: string;
  multiple: boolean;
  items: ReactNode[];
  disabled: boolean;
  selected: number[];
  onChange: (selected: number[]) => void;
}) {
  const group = { "aria-labelledby": labelledBy, isDisabled: disabled, className: "board-choices" };
  if (multiple) {
    return (
      <CheckboxGroup {...group} value={selected.map(String)} onChange={(values) => onChange(values.map(Number))}>
        {items.map((item, index) => (
          <Checkbox className="board-choice" key={index} value={String(index)}>
            <span aria-hidden className="choice-mark">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 7.7 7 10.7 12 5.7" />
              </svg>
            </span>
            <span>{item}</span>
          </Checkbox>
        ))}
      </CheckboxGroup>
    );
  }
  return (
    <RadioGroup {...group} value={selected.length ? String(selected[0]) : null} onChange={(value) => onChange([Number(value)])}>
      {items.map((item, index) => (
        <Radio className="board-choice" key={index} value={String(index)}>
          <span aria-hidden className="choice-mark choice-dot" />
          <span>{item}</span>
        </Radio>
      ))}
    </RadioGroup>
  );
}
