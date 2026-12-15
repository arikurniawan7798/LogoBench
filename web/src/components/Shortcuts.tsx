import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { href, navigate, PROJECT_TABS, type Route } from "../router";
import { createShortcutMatcher, shortcutsEnabled, saveShortcutsEnabled, type GoPage } from "../shortcuts";
import { getTheme, nextTheme, setTheme, THEME_LABELS } from "../theme";
import { announce, LiveAnnouncer } from "./announcer";
import { cn } from "./ui/cn";
import { IconKeyboard } from "./ui/icons";

import ShortcutsDialog from "./ShortcutsDialog";

type ShortcutsApi = { openHelp: () => void; enabled: boolean; setEnabled: (on: boolean) => void };

const ShortcutsContext = createContext<ShortcutsApi>({ openHelp: () => {}, enabled: true, setEnabled: () => {} });

export const useShortcuts = () => useContext(ShortcutsContext);

const GO: Record<GoPage, () => string> = {
  home: href.home,
  compare: href.compare,
  forms: href.forms,
  tools: href.tools,
  settings: href.settings,
};

/**
 * Listens for the keyboard shortcuts (see shortcuts.ts), hosts the "Keyboard shortcuts" help dialog and the app's
 * polite live region. "?" always opens the help; the single-key shortcuts can be turned off there (WCAG 2.1.4).
 * Nothing fires while a modal dialog is open or while typing in a field.
 */
export function ShortcutsProvider({ route, children }: { route: Route; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabledState] = useState(shortcutsEnabled);
  const opener = useRef<HTMLElement | null>(null);
  const routeRef = useRef(route);
  routeRef.current = route;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const openHelp = useCallback(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }, []);

  const close = useCallback(() => setOpen(false), []);

  // Focus goes back to whatever had it when the help opened (once the dialog has unmounted).
  useEffect(() => {
    if (open) return;
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) el.focus();
  }, [open]);

  const setEnabled = useCallback((on: boolean) => {
    saveShortcutsEnabled(on);
    setEnabledState(on);
  }, []);

  useEffect(() => {
    const match = createShortcutMatcher();
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      // Another modal (or this help) is open: its own keys (Esc, Tab) win.
      if (document.querySelector("dialog[open]")) return;
      const action = match(e);
      if (!action) return;
      if (action.type === "help") {
        e.preventDefault();
        openHelp();
        return;
      }
      if (!enabledRef.current || action.type === "pending") return;
      const r = routeRef.current;
      switch (action.type) {
        case "go":
          e.preventDefault();
          navigate(GO[action.page]());
          break;
        case "tab": {
          const tab = PROJECT_TABS[action.index];
          if (r.page !== "project" || !tab) return;
          e.preventDefault();
          navigate(href.project(r.id, tab.id));
          break;
        }
        case "search": {
          const field = document.querySelector<HTMLElement>("[data-shortcut-search]");
          if (!field) return;
          e.preventDefault();
          field.focus();
          break;
        }
        case "theme": {
          e.preventDefault();
          const next = nextTheme(getTheme());
          setTheme(next);
          announce(`Theme: ${THEME_LABELS[next]}`);
          break;
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openHelp]);

  const api = useMemo(() => ({ openHelp, enabled, setEnabled }), [openHelp, enabled, setEnabled]);

  return (
    <ShortcutsContext.Provider value={api}>
      {children}
      <LiveAnnouncer />
      {open && <ShortcutsDialog onClose={close} enabled={enabled} onToggle={setEnabled} />}
    </ShortcutsContext.Provider>
  );
}

/** The visible hint in the sidebar: opens the help dialog. */
export function ShortcutsButton({ className }: { className?: string }) {
  const { openHelp } = useShortcuts();
  return (
    <button
      type="button"
      onClick={openHelp}
      title="Keyboard shortcuts (?)"
      aria-keyshortcuts="?"
      className={cn(
        "flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-accent-soft hover:text-accent-text pointer-coarse:h-11 md:max-lg:justify-center md:max-lg:px-0",
        className,
      )}
    >
      <IconKeyboard className="size-4" />
      <span className="flex-1 text-left md:max-lg:sr-only">Keyboard shortcuts</span>
      <kbd className="rounded border border-line-strong bg-surface px-1.5 font-sans text-[0.6875rem] leading-4 text-fg-muted md:max-lg:hidden" aria-hidden="true">
        ?
      </kbd>
    </button>
  );
}
