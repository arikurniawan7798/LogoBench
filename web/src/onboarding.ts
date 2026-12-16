import type { Project, PublicSettings } from "./api";

/** Is an AI provider usable? Gemini needs a key on the server, Cloudflare an account id and token, a hosted
 * OpenAI-compatible endpoint a key (a local one on localhost needs none); Ollama runs without one. */
export type KeyStatus = "unknown" | "ok" | "missing";

const LOCAL_URL_RE = /^http:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i;

export function keyStatus(s: PublicSettings | null): KeyStatus {
  if (!s) return "unknown";
  switch (s.provider) {
    case "ollama":
      return "ok";
    case "cloudflare":
      return s.hasCloudflareToken && s.hasCloudflareAccount ? "ok" : "missing";
    case "openai-compatible":
      return s.hasOpenaiKey || LOCAL_URL_RE.test(s.openaiBaseUrl ?? "") ? "ok" : "missing";
    default:
      return s.hasGeminiKey ? "ok" : "missing";
  }
}

/** localStorage flag: the demo's "How to explore this demo" guide was dismissed. */
export const TOUR_KEY = "logobench.demoTourDismissed";

export function tourDismissed(): boolean {
  try {
    return window.localStorage.getItem(TOUR_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissTour(): void {
  try {
    window.localStorage.setItem(TOUR_KEY, "1");
  } catch {
    /* storage blocked: hidden for this page view only */
  }
}

/**
 * Which onboarding cards the Logos page shows.
 * - welcome: a local first run (no logos yet), with the key status as its first step;
 * - keyWarning: local, logos exist, but the AI provider has no key (saved results stay viewable);
 * - tour: the read-only demo (while loading too, unless the demo has no logos), until dismissed.
 * Nothing while the server's mode is unknown.
 */
export function homeCards(o: { demo: boolean; locked: boolean; projectCount: number; key: KeyStatus; tourDismissed: boolean }): {
  welcome: boolean;
  keyWarning: boolean;
  tour: boolean;
} {
  // projectCount -1 = still loading: the demo guide shows from the first paint, so nothing below it moves.
  if (o.demo) return { welcome: false, keyWarning: false, tour: !o.tourDismissed && o.projectCount !== 0 };
  if (o.locked) return { welcome: false, keyWarning: false, tour: false };
  const welcome = o.projectCount === 0;
  return { welcome, keyWarning: !welcome && o.key === "missing", tour: false };
}

/** The search box appears from this many logos up. */
export const FILTER_MIN = 6;

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

/** Logos whose name contains the query (case- and accent-insensitive). An empty query keeps everything. */
export function filterProjects<T extends Pick<Project, "name">>(list: T[], query: string): T[] {
  const q = fold(query);
  return q ? list.filter((p) => fold(p.name).includes(q)) : list;
}

export const README_URL = "https://github.com/arikurniawan7798/LogoBench#quick-start";
