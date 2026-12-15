export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "logobench.theme";

export function isThemeChoice(v: unknown): v is ThemeChoice {
  return v === "system" || v === "light" || v === "dark";
}

/** The saved choice, or "system" when nothing (valid) is saved or storage is unavailable. */
export function loadTheme(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    return isThemeChoice(v) ? v : "system";
  } catch {
    return "system";
  }
}

/** Light/Dark force a palette through data-theme; System removes it so the OS preference decides. */
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  // The browser UI colour (index.html has one per OS scheme) follows a forced choice too.
  for (const meta of Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))) {
    const scheme = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_COLOR[choice === "system" ? scheme : choice];
  }
}

/** Canvas colours (index.css --lb-canvas) for the browser's theme-color. */
const THEME_COLOR = { light: "#f6f6f8", dark: "#0b0b0e" } as const;

export function saveTheme(choice: ThemeChoice): void {
  try {
    if (choice === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, choice);
  } catch {
    /* private mode / blocked storage: the choice still applies for this page view */
  }
}

/* ---------- shared store: the sidebar switch and the "t" shortcut stay in sync ---------- */

const listeners = new Set<() => void>();
/** Holds the choice only when storage refused it, so the page still reflects what was picked. */
let unsaved: ThemeChoice | null = null;

export function getTheme(): ThemeChoice {
  return unsaved ?? loadTheme();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Applies, remembers and broadcasts a choice. */
export function setTheme(choice: ThemeChoice): void {
  applyTheme(choice);
  saveTheme(choice);
  unsaved = loadTheme() === choice ? null : choice;
  for (const l of [...listeners]) l();
}

export const THEME_LABELS: Record<ThemeChoice, string> = { light: "Light", dark: "Dark", system: "Auto" };

/** Light → Dark → Auto → Light. */
export function nextTheme(c: ThemeChoice): ThemeChoice {
  return c === "light" ? "dark" : c === "dark" ? "system" : "light";
}
