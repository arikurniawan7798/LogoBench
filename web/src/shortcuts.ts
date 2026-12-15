/**
 * Keyboard shortcuts: the pure part (which key does what). The React part (listener, help dialog, on/off preference)
 * is components/Shortcuts.tsx.
 *
 * Every shortcut only navigates, moves focus or changes the theme, so none of them can change data (safe in the demo).
 * Keys typed into fields and anything with Ctrl, Cmd or Alt are ignored, so browser and screen-reader shortcuts keep
 * working; Shift is only accepted for "?".
 */

export type GoPage = "home" | "compare" | "forms" | "tools" | "settings";

export type ShortcutAction =
  | { type: "help" }
  | { type: "theme" }
  | { type: "search" }
  | { type: "tab"; index: number }
  | { type: "go"; page: GoPage }
  | { type: "pending" };

/** The subset of a KeyboardEvent the matcher reads (easy to build in tests). */
export type KeyLike = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
  timeStamp: number;
};

/** localStorage key: "off" turns the single-key shortcuts off ("?" keeps working). */
export const SHORTCUTS_KEY = "logobench.shortcuts";

export const GO_KEYS: Record<string, GoPage> = { h: "home", c: "compare", f: "forms", t: "tools", s: "settings" };

/** Number of project tabs reachable with the digit keys. */
export const TAB_KEYS = 7;

/** Shown in the help dialog, in this order. */
export const SHORTCUT_LIST: { keys: string[][]; label: string; group: "General" | "Go to" | "Project" }[] = [
  { keys: [["?"]], label: "Show this help", group: "General" },
  { keys: [["/"]], label: "Filter the logo list (Logos page, 6 or more logos)", group: "General" },
  { keys: [["t"]], label: "Cycle the theme: Light, Dark, Auto", group: "General" },
  { keys: [["Esc"]], label: "Close a dialog or the menu", group: "General" },
  { keys: [["g", "h"]], label: "Go to Logos (home)", group: "Go to" },
  { keys: [["g", "c"]], label: "Go to Compare", group: "Go to" },
  { keys: [["g", "f"]], label: "Go to Forms", group: "Go to" },
  { keys: [["g", "t"]], label: "Go to Tools", group: "Go to" },
  { keys: [["g", "s"]], label: "Go to Settings", group: "Go to" },
  { keys: [["1"], ["7"]], label: "Open project tab 1 to 7 (Review … Identity)", group: "Project" },
  { keys: [["←"], ["→"]], label: "Previous or next tab, when the tab bar has focus", group: "Project" },
];

/** True for elements that take typed text: text-like inputs, textareas, selects and contenteditable regions. */
export function isTypingTarget(t: EventTarget | null): boolean {
  if (!t || typeof (t as Element).tagName !== "string") return false;
  const el = t as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") {
    const type = ((el as HTMLInputElement).type || "text").toLowerCase();
    return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "image"].includes(type);
  }
  return el.isContentEditable || el.getAttribute("contenteditable") === "" || el.getAttribute("contenteditable") === "true";
}

/**
 * Returns a stateful matcher (it remembers a pending "g" for `windowMs`). It answers the action for a key press, or
 * null when the key is not a shortcut (the caller then leaves the event alone).
 */
export function createShortcutMatcher(windowMs = 1500): (e: KeyLike) => ShortcutAction | null {
  let gAt: number | null = null;
  return (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) {
      gAt = null;
      return null;
    }
    if (e.key === "?") {
      gAt = null;
      return { type: "help" };
    }
    if (e.shiftKey) {
      gAt = null;
      return null;
    }
    if (gAt !== null) {
      const within = e.timeStamp - gAt <= windowMs;
      gAt = null;
      const page = GO_KEYS[e.key];
      return within && page ? { type: "go", page } : null;
    }
    if (e.key === "g") {
      gAt = e.timeStamp;
      return { type: "pending" };
    }
    if (e.key === "t") return { type: "theme" };
    if (e.key === "/") return { type: "search" };
    if (/^[1-9]$/.test(e.key) && Number(e.key) <= TAB_KEYS) return { type: "tab", index: Number(e.key) - 1 };
    return null;
  };
}

export function shortcutsEnabled(): boolean {
  try {
    return window.localStorage.getItem(SHORTCUTS_KEY) !== "off";
  } catch {
    return true;
  }
}

export function saveShortcutsEnabled(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(SHORTCUTS_KEY);
    else window.localStorage.setItem(SHORTCUTS_KEY, "off");
  } catch {
    /* storage blocked: the choice lasts for this page view */
  }
}
