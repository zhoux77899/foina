import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Tab, TabList, TabPanel, Tabs } from "./board-ui/tabs";
import { ChatGlyph, EditorGlyph } from "./icons";
import type { Messages } from "./messages";

const panes = [
  { id: "chat", Icon: ChatGlyph },
  { id: "editor", Icon: EditorGlyph },
] as const;
export type Pane = (typeof panes)[number]["id"];

interface TabContour {
  outline: string;
  fill: string;
  fillTransform: string;
  strokeWidth: number;
  hoverX: number;
  hoverY: number;
}

function measureContour(frame: HTMLElement, strip: HTMLElement, active: HTMLElement, neighbor: HTMLElement): TabContour {
  const area = strip.getBoundingClientRect();
  const frameBounds = frame.getBoundingClientRect();
  const bounds = active.getBoundingClientRect();
  const neighborBounds = neighbor.getBoundingClientRect();
  const radius = Number.parseFloat(getComputedStyle(active).borderTopLeftRadius);
  const frameBorder = Number.parseFloat(getComputedStyle(frame).borderTopWidth);
  const scale = window.devicePixelRatio;
  const strokeWidth = 1 / scale;

  // Snap in viewport coordinates so the straight strokes each cover one device pixel.
  const snap = (position: number) => (Math.floor(position * scale) + 0.5) / scale;
  const left = snap(bounds.left);
  const right = snap(bounds.right);
  const baseline = snap(area.bottom);
  const joinsFrameTop = Math.abs(area.top - frameBounds.top - frameBorder) < strokeWidth / 2;
  const joinsFrameLeft = bounds.left === area.left;
  const top = joinsFrameTop ? (Math.round(frameBounds.top * scale) + 0.5) / scale : snap(area.top);
  const upperTangent = top + radius;
  const lowerTangent = baseline - radius;
  const arc = (sweep: 0 | 1, x: number, y: number) => `A ${radius} ${radius} 0 0 ${sweep} ${x} ${y}`;

  const capLeft = joinsFrameLeft ? area.left : left + radius;
  const capRight = right - radius;
  const leftSide = `H ${left - radius} ${arc(0, left, lowerTangent)} V ${upperTangent} ${arc(1, capLeft, top)}`;
  const rightSide = `${arc(1, right, upperTangent)} V ${lowerTangent} ${arc(0, right + radius, baseline)}`;
  // The visible frame supplies the top stroke when the strip touches it.
  const outlineStart = joinsFrameLeft ? `M ${area.left} ${top}` : `M ${area.left} ${baseline} ${leftSide}`;
  const capStroke = joinsFrameTop ? `M ${capRight} ${top}` : `H ${capRight}`;
  const outline = `${joinsFrameTop && joinsFrameLeft ? "" : outlineStart} ${capStroke} ${rightSide} H ${area.right}`;

  const fillEnd = joinsFrameLeft
    ? `H ${area.left}`
    : `H ${left - radius} V ${baseline} ${arc(0, left, lowerTangent)} V ${upperTangent} ${arc(1, capLeft, top)}`;
  const fill = `M ${capLeft} ${top} H ${capRight} ${rightSide} V ${baseline + strokeWidth} ${fillEnd} Z`;

  // Move just the hover fill onto the same center as the neighboring flare.
  const neighborEdge = joinsFrameLeft ? neighborBounds.left : neighborBounds.right;
  const sharedEdge = joinsFrameLeft ? right : left;
  return {
    outline,
    fill,
    fillTransform: `translate(${-area.left} ${-area.top})`,
    strokeWidth,
    hoverX: sharedEdge - neighborEdge,
    hoverY: baseline - neighborBounds.bottom,
  };
}

export function WorkspaceTabs({ messages, labelId, pane, setPane, chatContent }: {
  messages: Messages;
  labelId: string;
  pane: Pane;
  setPane: (pane: Pane) => void;
  chatContent: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [contour, setContour] = useState<TabContour | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    const frame = host?.closest<HTMLElement>(".workspace");
    if (!host || !frame) return;

    const measure = () => {
      const strip = host.querySelector<HTMLElement>(".workspace-tab-strip");
      const active = strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      const neighbor = strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="false"]');
      if (!strip || !active || !neighbor || !strip.offsetWidth) return;

      observer.observe(strip);
      observer.observe(active);
      observer.observe(neighbor);
      const next = measureContour(frame, strip, active, neighbor);
      setContour((current) => current && current.outline === next.outline && current.fill === next.fill
        && current.fillTransform === next.fillTransform
        && current.strokeWidth === next.strokeWidth && current.hoverX === next.hoverX && current.hoverY === next.hoverY
        ? current : next);
    };

    const observer = new ResizeObserver(measure);
    observer.observe(host);
    let resolution: MediaQueryList;

    function watchScale() {
      resolution?.removeEventListener("change", watchScale);
      resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution.addEventListener("change", watchScale);
      measure();
    }

    watchScale();
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      resolution.removeEventListener("change", watchScale);
      window.removeEventListener("resize", measure);
    };
  }, [pane]);

  const hoverOffset = contour ? {
    "--tab-hover-x": `${contour.hoverX}px`,
    "--tab-hover-y": `${contour.hoverY}px`,
  } as CSSProperties : undefined;

  return (
    <div className="workspace-tabs" ref={hostRef} style={hoverOffset}>
      {contour && (
        <svg className="workspace-tab-contour" aria-hidden="true">
          <path className="workspace-tab-fill" d={contour.fill} transform={contour.fillTransform} />
        </svg>
      )}
      {contour && createPortal(
        <svg className="workspace-tab-stroke" aria-hidden="true">
          <path className="workspace-tab-outline" d={contour.outline} strokeWidth={contour.strokeWidth} />
        </svg>,
        document.body,
      )}
      <Tabs className="workspace-tab-group" selectedKey={pane} onSelectionChange={(key) => {
        if (key === "chat" || key === "editor") setPane(key);
      }}>
        <TabList aria-labelledby={labelId} className="workspace-tab-strip">
          {panes.map(({ id, Icon }) => (
            <Tab key={id} id={id} data-testid={`tab-${id}`}>
              <span className="tab-label"><Icon />{messages[id]}</span>
            </Tab>
          ))}
        </TabList>
        {panes.map(({ id }) => (
          <TabPanel key={id} id={id} className="workspace-tab-panel">
            <div className="pane-canvas" data-testid={`pane-${id}`}>
              {id === "chat" ? chatContent : null}
            </div>
          </TabPanel>
        ))}
      </Tabs>
    </div>
  );
}
