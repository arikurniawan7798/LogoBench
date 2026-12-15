import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "./cn";
import { IconChevronRight } from "./icons";

export type TabItem = { id: string; label: string };

/**
 * WAI-ARIA tablist with automatic activation: Left/Right arrows (wrapping), Home and End move to and select a tab;
 * only the active tab is in the tab order. `idPrefix` builds the tab ids (`${idPrefix}-${id}`), and each tab controls
 * the panel `${panelPrefix}-${id}`.
 *
 * When the tabs do not fit (phones), the row scrolls sideways: the clipped edge fades out and shows a chevron that
 * scrolls further (pointer users; keyboard users move with the arrows), and the active tab is kept in view.
 */
export function Tabs({
  items,
  active,
  onSelect,
  label,
  idPrefix = "tab",
  panelPrefix = "panel",
  className,
}: {
  items: readonly TabItem[];
  active: string;
  onSelect: (id: string) => void;
  label: string;
  idPrefix?: string;
  panelPrefix?: string;
  className?: string;
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
  }, []);

  useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  // Keep the active tab visible (e.g. after a digit shortcut or a deep link to the last tab).
  useEffect(() => {
    refs.current[active]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    measure();
  }, [active, measure]);

  const nudge = (dir: 1 | -1) => {
    const el = scroller.current;
    if (el) el.scrollBy?.({ left: dir * el.clientWidth * 0.6 });
  };

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const i = items.findIndex((t) => t.id === active);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const id = items[next].id;
    onSelect(id);
    refs.current[id]?.focus();
  }

  return (
    <div className={cn("relative", className)}>
    <div
      ref={scroller}
      role="tablist"
      aria-label={label}
      onKeyDown={onKey}
      onScroll={measure}
      className="flex gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {items.map((t) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-${t.id}`}
            aria-selected={selected}
            aria-controls={`${panelPrefix}-${t.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(t.id)}
            className={cn(
              "relative shrink-0 whitespace-nowrap px-3 py-3 text-sm font-medium transition-colors duration-150",
              "after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:rounded-full after:transition-colors",
              "focus-visible:-outline-offset-4 focus-visible:rounded-lg",
              selected ? "text-fg after:bg-accent" : "text-fg-muted after:bg-transparent hover:text-fg hover:after:bg-line-strong",
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
      {edges.left && <EdgeButton side="left" onClick={() => nudge(-1)} />}
      {edges.right && <EdgeButton side="right" onClick={() => nudge(1)} />}
    </div>
  );
}

/** Fade plus chevron over a clipped edge of the tab row. Mouse/touch only: keyboard users move with the arrow keys. */
function EdgeButton({ side, onClick }: { side: "left" | "right"; onClick: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      onClick={onClick}
      data-edge={side}
      className={cn(
        "absolute inset-y-0 z-10 flex w-11 items-center text-fg-muted hover:text-fg",
        side === "left"
          ? "left-0 justify-start bg-linear-to-r from-canvas from-45% to-transparent pl-0.5"
          : "right-0 justify-end bg-linear-to-l from-canvas from-45% to-transparent pr-0.5",
      )}
    >
      <IconChevronRight className={cn("size-4", side === "left" && "rotate-180")} />
    </button>
  );
}

/** The panel for the active tab. Focusable so keyboard users can reach content that has no controls. */
export function TabPanel({ id, labelledBy, children, className }: { id: string; labelledBy: string; children: ReactNode; className?: string }) {
  return (
    <div role="tabpanel" id={id} aria-labelledby={labelledBy} tabIndex={0} className={cn("focus-visible:outline-offset-8 focus-visible:rounded-sm", className)}>
      {children}
    </div>
  );
}
