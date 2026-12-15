import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type AppConfig } from "../api";
import { cn } from "./ui/cn";
import { IconClose, IconInfo, IconLock } from "./ui/icons";

/**
 * Read-only public demo (server DEMO_MODE). The server refuses every write with 403 DEMO_MODE; the UI says so up front:
 * a dismissible banner, and every control that would change data or ask the model is disabled (never hidden) with a
 * tooltip, an accessible description and a visible note nearby.
 */
export type DemoState = { demo: boolean; repoUrl?: string };

export const DEMO_DISABLED_TEXT = "Disabled in the read-only demo";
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
 * Asks GET /api/config once, then renders the app. Nothing renders until the answer arrives (a same-origin request,
 * a few ms), so a demo never shows enabled controls for a moment. If the request fails, the app runs as normal.
 * `value` skips the request (tests).
 */
export function DemoProvider({ value, children }: { value?: DemoState; children: ReactNode }) {
  const [state, setState] = useState<DemoState | null>(value ?? null);
  useEffect(() => {
    if (value) {
      setState(value);
      return;
    }
    let live = true;
    api.getConfig().then(
      (c) => live && setState(normalize(c)),
      () => live && setState({ demo: false }),
    );
    return () => {
      live = false;
    };
  }, [value]);
  if (!state) return null;
  return (
    <DemoContext.Provider value={state}>
      {children}
      {state.demo && (
        <span id={DEMO_NOTE_ID} hidden>
          {DEMO_DISABLED_TEXT}. Run LogoBench locally to use your own logos and API key.
        </span>
      )}
    </DemoContext.Provider>
  );
}

export const useDemo = (): DemoState => useContext(DemoContext);

export type LockProps = { disabled?: boolean; "aria-disabled"?: true; title?: string; "aria-describedby"?: string };

/** Props that lock a control in the demo (spread them last); an empty object otherwise, so normal mode is unchanged. */
export function useDemoLock(): LockProps {
  const { demo } = useDemo();
  return demo ? { disabled: true, "aria-disabled": true, title: DEMO_DISABLED_TEXT, "aria-describedby": DEMO_NOTE_ID } : {};
}

/** Small visible note next to locked controls (renders nothing outside the demo). */
export function DemoNote({ children, className }: { children?: ReactNode; className?: string }) {
  const { demo } = useDemo();
  if (!demo) return null;
  return (
    <p className={cn("flex items-center gap-1.5 text-xs font-medium text-fg-muted", className)}>
      <IconLock className="size-3.5 shrink-0" />
      <span>{children ?? DEMO_DISABLED_TEXT}</span>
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
            <a href={repoUrl} target="_blank" rel="noopener noreferrer" className="font-medium">
              Get the source on GitHub
            </a>
          )}
        </p>
        <button
          type="button"
          className="-my-1 -mr-1.5 grid size-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-info/10 hover:text-fg"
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
