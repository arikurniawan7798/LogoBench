import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "./cn";
import { controlClasses, errorClasses, hintClasses, labelClasses } from "./Field";
import { IconCheck } from "./icons";

export type SelectMenuOption = {
  value: string;
  /** Main line (medium weight). Also used for typeahead. */
  label: string;
  /** Second, muted line; wraps in the list, truncated in the trigger. */
  description?: string;
  disabled?: boolean;
};
export type SelectMenuGroup = {
  id: string;
  /** Small uppercase heading; omit for an unlabelled group. */
  label?: string;
  /** Draw a divider above this group (e.g. a trailing "Other…" option). */
  divider?: boolean;
  options: SelectMenuOption[];
};

type Props = {
  id: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  groups: SelectMenuGroup[];
  placeholder?: string;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  /** Blocks form submission while the value is empty (a visually hidden required input carries the constraint). */
  required?: boolean;
  /** Extra ids for aria-describedby (e.g. a note about the selected option). */
  describedBy?: string;
  /** Show the selected option's description in the trigger (one line, truncated). Default true. */
  showDescription?: boolean;
  wrapperClassName?: string;
};

const MAX_PANEL = 320; // px, ~20rem
const GAP = 4;
const MARGIN = 8;

/**
 * A styled single-select (WAI-ARIA "select-only combobox"): a button-like trigger with role="combobox" keeps focus,
 * and a listbox rendered in a portal (fixed, exactly as wide as the trigger, flipping upward when there is no room
 * below) shows two-line options in labelled groups. Keyboard: ArrowUp/Down, Home/End, Enter/Space, Escape, Tab,
 * typeahead. Works inside a disabled <fieldset> (the trigger is a <button>).
 */
export function SelectMenu({
  id,
  label,
  value,
  onChange,
  groups,
  placeholder = "Choose…",
  hint,
  error,
  disabled,
  required,
  describedBy,
  showDescription = true,
  wrapperClassName,
}: Props) {
  const auto = useId().replace(/:/g, "");
  const labelId = `${id}-label`;
  const listId = `${id}-listbox`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const optId = (i: number) => `${id}-opt-${auto}-${i}`;

  const flat = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const selectedIndex = flat.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? flat[selectedIndex] : undefined;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [shown, setShown] = useState(false);
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number; up: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });

  const firstEnabled = useCallback((from: number, step: 1 | -1) => {
    for (let i = from; i >= 0 && i < flat.length; i += step) if (!flat[i]!.disabled) return i;
    return -1;
  }, [flat]);

  const place = useCallback(() => {
    const t = triggerRef.current;
    if (!t) return;
    const r = t.getBoundingClientRect();
    const vh = window.innerHeight;
    const below = vh - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const wanted = Math.min(MAX_PANEL, panelRef.current?.scrollHeight ?? MAX_PANEL);
    const up = below < wanted && above > below;
    const maxHeight = Math.max(120, Math.min(MAX_PANEL, up ? above : below));
    setPos(
      up
        ? { left: r.left, width: r.width, bottom: vh - r.top + GAP, maxHeight, up }
        : { left: r.left, width: r.width, top: r.bottom + GAP, maxHeight, up },
    );
  }, []);

  const openMenu = useCallback((activeIndex?: number) => {
    if (disabled) return;
    setActive(activeIndex ?? (selectedIndex >= 0 ? selectedIndex : firstEnabled(0, 1)));
    setOpen(true);
  }, [disabled, selectedIndex, firstEnabled]);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setShown(false);
    typed.current = { text: "", at: 0 };
    if (refocus) triggerRef.current?.focus();
  }, []);

  const choose = (i: number) => {
    const o = flat[i];
    if (!o || o.disabled) return;
    onChange(o.value);
    close(true);
  };

  // Position before paint, then fade/slide in on the next frame. Re-place on any scroll (capture) or resize.
  useLayoutEffect(() => {
    if (!open) return;
    place();
    const raf = requestAnimationFrame(() => {
      place();
      setShown(true);
    });
    const onMove = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      // The trigger scrolled out of view: close instead of leaving a panel floating over unrelated content.
      if (r && (r.bottom < 0 || r.top > window.innerHeight)) close(false);
      else place();
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, place, close]);

  // Outside pointer closes (without stealing focus from whatever was clicked).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent | MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      close(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open, close]);

  // Disabled while open (demo lock, parent fieldset): close.
  useEffect(() => {
    if (disabled && open) close(false);
  }, [disabled, open, close]);

  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(optId(active))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  const typeahead = (ch: string) => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > 600 ? ch : t.text + ch;
    t.at = now;
    const q = t.text.toLowerCase();
    const start = open && active >= 0 ? active : selectedIndex;
    const order = [...flat.keys()].map((k) => (k + Math.max(start, 0) + (t.text.length === 1 ? 1 : 0)) % flat.length);
    const hit = order.find((i) => !flat[i]!.disabled && flat[i]!.label.toLowerCase().startsWith(q));
    if (hit === undefined) return;
    if (!open) openMenu(hit);
    else setActive(hit);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const k = e.key;
    if (!open) {
      if (k === "ArrowDown" || k === "ArrowUp" || k === "Enter" || k === " ") {
        e.preventDefault();
        openMenu(k === "ArrowUp" && selectedIndex < 0 ? firstEnabled(flat.length - 1, -1) : undefined);
      } else if (k === "Home" || k === "End") {
        e.preventDefault();
        openMenu(k === "Home" ? firstEnabled(0, 1) : firstEnabled(flat.length - 1, -1));
      } else if (k.length === 1 && /\S/.test(k) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        typeahead(k);
      }
      return;
    }
    switch (k) {
      case "ArrowDown": {
        e.preventDefault();
        const n = firstEnabled(active + 1, 1);
        if (n >= 0) setActive(n);
        break;
      }
      case "ArrowUp": {
        e.preventDefault();
        const n = firstEnabled(active - 1, -1);
        if (n >= 0) setActive(n);
        break;
      }
      case "Home":
      case "PageUp":
        e.preventDefault();
        setActive(firstEnabled(0, 1));
        break;
      case "End":
      case "PageDown":
        e.preventDefault();
        setActive(firstEnabled(flat.length - 1, -1));
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        if (active >= 0) choose(active);
        else close(true);
        break;
      case "Escape":
        e.preventDefault();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
      default:
        if (k.length === 1 && /\S/.test(k) && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          typeahead(k);
        }
    }
  };

  const described = [error ? errorId : null, hint ? hintId : null, describedBy || null].filter(Boolean).join(" ") || undefined;

  let index = -1;
  const panelStyle: CSSProperties | undefined = pos
    ? { position: "fixed", left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }
    : { position: "fixed", visibility: "hidden" };

  return (
    <div className={cn("relative flex min-w-0 flex-col gap-1.5", wrapperClassName)}>
      <span id={labelId} className={labelClasses} onClick={() => triggerRef.current?.focus()}>
        {label}
      </span>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={labelId}
        aria-describedby={described}
        aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        disabled={disabled}
        onClick={() => (open ? close(true) : openMenu())}
        onKeyDown={onKeyDown}
        className={cn(
          controlClasses,
          "flex h-10 cursor-pointer items-center gap-2 pr-2.5 text-left pointer-coarse:h-11",
          open && "border-accent ring-3 ring-ring/30",
        )}
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5 truncate">
          {selected ? (
            <>
              <span className="shrink-0 font-medium text-fg">{selected.label}</span>
              {showDescription && selected.description && (
                <span className="min-w-0 truncate text-[0.8125rem] text-fg-muted">· {selected.description}</span>
              )}
            </>
          ) : (
            <span className="text-fg-subtle">{placeholder}</span>
          )}
        </span>
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={cn("size-[1.1rem] shrink-0 text-fg-subtle transition-transform duration-150 motion-reduce:transition-none", open && "rotate-180")}
        >
          <path d="M6 8l4 4 4-4" />
        </svg>
      </button>
      {required && (
        // Carries the form's required constraint; focus is passed on to the trigger.
        <input
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => {}}
          onFocus={() => triggerRef.current?.focus()}
          className="pointer-events-none absolute bottom-0 left-4 size-px opacity-0"
        />
      )}
      {error && (
        <p id={errorId} className={errorClasses}>
          {error}
        </p>
      )}
      {hint && (
        <p id={hintId} className={hintClasses}>
          {hint}
        </p>
      )}
      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={listId}
            role="listbox"
            aria-labelledby={labelId}
            tabIndex={-1}
            style={panelStyle}
            data-placement={pos?.up ? "top" : "bottom"}
            className={cn(
              "z-50 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1 shadow-pop",
              "transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
              shown ? "translate-y-0 opacity-100" : cn("opacity-0", pos?.up ? "translate-y-1" : "-translate-y-1"),
            )}
            onMouseDown={(e) => e.preventDefault() /* keep focus on the trigger */}
          >
            {groups.map((g) => (
              <div
                key={g.id}
                role="group"
                aria-label={g.label}
                className={cn(g.divider && "mt-1 border-t border-line pt-1")}
              >
                {g.label && (
                  <div aria-hidden="true" className="px-2.5 pb-1 pt-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-fg-subtle">
                    {g.label}
                  </div>
                )}
                {g.options.map((o) => {
                  index++;
                  const i = index;
                  const isSel = o.value === value;
                  const isActive = i === active;
                  return (
                    <div
                      key={o.value}
                      id={optId(i)}
                      data-value={o.value}
                      role="option"
                      aria-selected={isSel}
                      aria-disabled={o.disabled || undefined}
                      onMouseEnter={() => !o.disabled && setActive(i)}
                      onClick={() => choose(i)}
                      className={cn(
                        "flex min-h-10 cursor-pointer items-start gap-2 rounded-lg px-2.5 py-2 pointer-coarse:min-h-11",
                        isSel && "bg-accent-soft",
                        isActive && !isSel && "bg-accent-soft/70",
                        isActive && "ring-1 ring-inset ring-accent-line",
                        o.disabled && "cursor-not-allowed opacity-50",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className={cn("block text-sm font-medium leading-5", isSel || isActive ? "text-accent-text" : "text-fg")}>
                          {o.label}
                        </span>
                        {o.description && (
                          <span className="mt-0.5 block text-xs leading-[1.125rem] text-fg-muted">{o.description}</span>
                        )}
                      </span>
                      <IconCheck className={cn("mt-0.5 size-4 shrink-0 text-accent-text", !isSel && "invisible")} />
                    </div>
                  );
                })}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
