import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type AppConfig } from "../api";
import { cn } from "./ui/cn";
import { IconClose, IconInfo, IconLock } from "./ui/icons";

/**
 * Read-only public demo (server DEMO_MODE). The server refuses every write with 403 DEMO_MODE; the UI says so up front:
 * a dismissible banner, and every control that would change data or ask the model is disabled (never hidden) with a
 * tooltip, an accessible description and a visible note nearby.
 */
export type DemoState = {
  demo: boolean;
  repoUrl?: string;
  /** The mode check failed (server unreachable, busy, seeding, rate-limited): controls stay locked while it retries. */
  unknown?: boolean;
};
/** What pages read: the state plus `locked` (lock controls: a demo, or a mode that is not known yet). */
export type DemoInfo = DemoState & { locked: boolean };

export const DEMO_DISABLED_TEXT = "Disabled in the read-only demo";
export const UNKNOWN_MODE_TEXT = "Unavailable until the server answers";
/** Hidden description every locked control points at with aria-describedby. */
export const DEMO_NOTE_ID = "demo-disabled-note";
export const BANNER_KEY = "logobench.demoBannerDismissed";

const DemoContext = createContext<DemoState>({ demo: false });

/** Only an https link from the server is shown. */
const safeRepoUrl = (u: unknown): string | undefined => (typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : undefined);

function normalize(c: AppConfig): DemoState {
  return c.demo === true ? { demo: true, repoUrl: safeRepoUrl(c.repoUrl) } : { demo: false };
}

/**
 * Asks GET /api/config, then renders the app. Nothing renders until the first answer (a same-origin request, a few ms),
 * so a demo never shows enabled controls for a moment. A failed check (offline, 429, 503 while seeding) never falls back
 * to the normal, writable UI: the app renders with every mutating control locked and the check is retried with
 * backoff (1 s, 2 s, 4 s ... up to 30 s) until it answers. `value` skips the request (tests).
 */
export function DemoProvider({ value, children, retryBaseMs = 1000 }: { value?: DemoState; children: ReactNode; retryBaseMs?: number }) {
  const [state, setState] = useState<DemoState | null>(value ?? null);
  useEffect(() => {
    if (value) {
      setState(value);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (n: number) => {
      api.getConfig().then(
        (c) => live && setState(normalize(c)),
        () => {
          if (!live) return;
          setState((s) => (s && !s.unknown ? s : { demo: false, unknown: true }));
          timer = setTimeout(() => attempt(n + 1), Math.min(retryBaseMs * 2 ** n, 30_000));
        },
      );
    };
    attempt(0);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [value, retryBaseMs]);
  if (!state) return null;
  return (
    <DemoContext.Provider value={state}>
      {children}
      {(state.demo || state.unknown) && (
        <span id={DEMO_NOTE_ID} hidden>
          {state.demo
            ? `${DEMO_DISABLED_TEXT}. Run LogoBench locally to use your own logos and API key.`
            : `${UNKNOWN_MODE_TEXT}. Waiting for the LogoBench server to confirm its mode.`}
        </span>
      )}
    </DemoContext.Provider>
  );
}

export function useDemo(): DemoInfo {
  const s = useContext(DemoContext);
  return { ...s, locked: s.demo || !!s.unknown };
}

export type LockProps = { disabled?: boolean; "aria-disabled"?: true; title?: string; "aria-describedby"?: string };

/** Props that lock a control in the demo or while the mode is unknown (spread them last); `{}` otherwise. */
export function useDemoLock(): LockProps {
  const { demo, locked } = useDemo();
  if (!locked) return {};
  return { disabled: true, "aria-disabled": true, title: demo ? DEMO_DISABLED_TEXT : UNKNOWN_MODE_TEXT, "aria-describedby": DEMO_NOTE_ID };
}

/** Small visible note next to locked controls (renders nothing when nothing is locked). */
export function DemoNote({ children, className }: { children?: ReactNode; className?: string }) {
  const { demo, locked } = useDemo();
  if (!locked) return null;
  return (
    <p className={cn("flex items-center gap-1.5 text-xs font-medium text-fg-muted", className)}>
      <IconLock className="size-3.5 shrink-0" />
      <span>{demo ? (children ?? DEMO_DISABLED_TEXT) : UNKNOWN_MODE_TEXT}</span>
    </p>
  );
}

function readDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(BANNER_KEY) === "1";
  } catch {
    return false;
  }
}

/** Slim notice under the top bar. Dismissing it lasts for this browser tab (sessionStorage); a new tab shows it again. */
export function DemoBanner() {
  const { demo, repoUrl } = useDemo();
  const [dismissed, setDismissed] = useState(readDismissed);
  if (!demo || dismissed) return null;
  return (
    <div role="region" aria-label="Demo notice" className="border-b border-info-line bg-info-soft">
      <div className="mx-auto flex w-full max-w-6xl items-start gap-3 px-4 py-2 text-[0.8125rem] leading-5 text-fg sm:items-center sm:px-6 lg:px-8">
        <IconInfo className="mt-0.5 size-4 shrink-0 text-info sm:mt-0" />
        <p className="min-w-0 flex-1">
          <span className="font-semibold">Read-only demo with sample data</span> — AI actions are disabled.{" "}
          {repoUrl && (
            <a href={repoUrl} target="_blank" rel="noopener noreferrer">
              Get the source on GitHub
            </a>
          )}
        </p>
        <button
          type="button"
          className="-my-1 -mr-1.5 grid size-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-info/10 hover:text-fg pointer-coarse:-my-2.5 pointer-coarse:size-11"
          aria-label="Dismiss demo notice"
          onClick={() => {
            try {
              window.sessionStorage.setItem(BANNER_KEY, "1");
            } catch {
              /* storage blocked: dismiss for this page view only */
            }
            setDismissed(true);
          }}
        >
          <IconClose className="size-4" />
        </button>
      </div>
    </div>
  );
}
