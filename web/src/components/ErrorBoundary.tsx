import { Component, type ErrorInfo, type ReactNode } from "react";
import { href } from "../router";
import { buttonClasses } from "./ui/Button";
import { IconAlert, IconRefresh } from "./ui/icons";

/** A lazy page chunk that failed to download (offline, or a new deploy replaced the hashed file). */
export function isChunkLoadError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk .* failed|error loading dynamically/i.test(msg);
}

type Props = { resetKey: string; children: ReactNode };
type State = { error: unknown; key: string };

/**
 * Catches a render error on one page so the rest of the app (sidebar, top bar) keeps working. Shows a friendly
 * fallback with Reload and a link home, never the error message or stack. Navigating elsewhere (a new resetKey)
 * clears it.
 */
export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error ?? new Error("Unknown error") };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    // A new route: start clean (after a failure, try again).
    return props.resetKey !== state.key ? { key: props.resetKey, error: null } : null;
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // Kept for the developer console only; the page never shows it.
    console.error("LogoBench page error", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const chunk = isChunkLoadError(this.state.error);
    return (
      <div className="mx-auto flex max-w-lg flex-col items-center gap-4 py-12 text-center" role="alert">
        <span className="grid size-12 place-items-center rounded-2xl bg-danger-soft text-danger [&_svg]:size-6">
          <IconAlert />
        </span>
        <h1 className="text-xl font-semibold tracking-tight text-fg">Something went wrong on this page</h1>
        <p className="text-[0.9375rem] leading-relaxed text-fg-muted">
          {chunk
            ? "Part of the app could not be loaded. The server may have restarted with a newer version, or the connection dropped. Reloading usually fixes it."
            : "LogoBench hit an unexpected problem while showing this page. Your saved work is safe on the server. Reload to try again, or go back to your logos."}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className={buttonClasses({ variant: "primary" })} onClick={() => window.location.reload()}>
            <IconRefresh className="size-4" />
            Reload page
          </button>
          <a href={href.home()} className={buttonClasses({ variant: "secondary" })}>
            Go to your logos
          </a>
        </div>
      </div>
    );
  }
}
