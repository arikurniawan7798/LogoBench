import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { href, PROJECT_TABS, type Route } from "../router";
import ThemeSwitch from "./ThemeSwitch";
import { DemoBanner, useDemo } from "./demo";
import { GlobalProgress } from "./loading";
import { announce } from "./announcer";
import { ConnectionBanner } from "./ConnectionBanner";
import { ShortcutsButton } from "./Shortcuts";
import { cn } from "./ui/cn";
import { buttonClasses } from "./ui/Button";
import { BrandSymbol, BrandWordmark } from "./Brand";
import {
  IconChevronRight,
  IconClose,
  IconCompare,
  IconForms,
  IconLogos,
  IconMenu,
  IconPlus,
  IconSettings,
  IconTools,
} from "./ui/icons";

type NavPage = "home" | "compare" | "forms" | "tools" | "settings";

export const NAV: { page: NavPage; label: string; to: string; Icon: typeof IconLogos }[] = [
  { page: "home", label: "Logos", to: href.home(), Icon: IconLogos },
  { page: "compare", label: "Compare", to: href.compare(), Icon: IconCompare },
  { page: "forms", label: "Forms", to: href.forms(), Icon: IconForms },
  { page: "tools", label: "Tools", to: href.tools(), Icon: IconTools },
  { page: "settings", label: "Settings", to: href.settings(), Icon: IconSettings },
];

const LABELS: Record<Route["page"], string> = {
  home: "Logos",
  project: "Project",
  compare: "Compare",
  forms: "Forms",
  tools: "Tools",
  settings: "Settings",
  notfound: "Page not found",
};

/* ---------- page title (breadcrumb leaf + document title) ---------- */

const TitleContext = createContext<(title: string | null) => void>(() => {});

/** Lets a page name itself (e.g. the project name) in the top bar breadcrumb and the window title. */
export function usePageTitle(title: string | null | undefined) {
  const set = useContext(TitleContext);
  useEffect(() => {
    set(title ?? null);
    return () => set(null);
  }, [set, title]);
}

/** "Harbor & Co. · Mockups – LogoBench", "Compare – LogoBench". */
export function documentTitle(route: Route, title: string | null): string {
  if (route.page === "project") {
    const tab = PROJECT_TABS.find((t) => t.id === route.tab)?.label ?? "Review";
    return `${title ? `${title} · ` : ""}${tab} – LogoBench`;
  }
  return `${title ?? LABELS[route.page]} – LogoBench`;
}

/** The page's h1, ignoring one React has hidden while the next page loads (Suspense keeps it mounted, display: none). */
function visibleHeading(main: HTMLElement): HTMLElement | null {
  for (const h of Array.from(main.querySelectorAll<HTMLElement>("h1"))) {
    if (!h.closest('[hidden], [style*="display: none"]')) return h;
  }
  return null;
}

/** Same page (a project's tabs count as one page): no focus move, the tab bar keeps focus. */
const pageKey = (r: Route) => (r.page === "project" ? `project/${r.id}` : r.page);

/**
 * After navigating to another page, move focus to its h1 (once it has rendered) and announce the new title, so
 * keyboard and screen-reader users land at the top of the new content. Never on the first load, never on a tab
 * switch, and never away from a control the user has focused inside the page meanwhile.
 */
function useRouteFocus(route: Route) {
  const key = pageKey(route);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const main = document.getElementById("main");
    if (!main) return;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      const active = document.activeElement;
      const free = !active || active === document.body || active === main || !main.contains(active);
      const h1 = visibleHeading(main);
      if (free) {
        const target = h1 ?? main;
        if (target !== main && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
      }
      announce(document.title);
    };
    const observer = new MutationObserver(() => {
      if (visibleHeading(main)) setTimeout(finish, 0);
    });
    observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "hidden"] });
    const timer = setTimeout(finish, 3000);
    if (visibleHeading(main)) setTimeout(finish, 0);
    return () => {
      done = true;
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [key]);
}

/* ---------- shell ---------- */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * App frame: skip link, global progress, a sidebar (full on lg, an icon rail on md, an off-canvas drawer with a menu
 * button below md), a slim top bar with the breadcrumb, and the main landmark.
 */
export function AppShell({ route, children }: { route: Route; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);
  const { demo, locked } = useDemo();
  // While the server's mode is not known yet, claim neither "runs locally" nor "demo".
  const status = demo
    ? { title: "Read-only public demo", head: "Read-only demo", line: "Sample data, no AI calls.", tone: "info" }
    : locked
      ? { title: "Waiting for the server", head: "Connecting…", line: "Checking how this server runs.", tone: "neutral" }
      : { title: "Runs locally", head: "Runs locally", line: "Only the logo goes to your AI provider.", tone: "success" };
  const activePage: NavPage | null = route.page === "project" ? "home" : route.page === "notfound" ? null : route.page;

  const close = useCallback((returnFocus: boolean) => {
    restoreFocus.current = returnFocus;
    setOpen(false);
  }, []);

  // Navigating (from the drawer or anywhere else) closes the drawer.
  useEffect(() => {
    setOpen(false);
  }, [route]);

  useEffect(() => {
    if (open) {
      const first = drawerRef.current?.querySelector<HTMLElement>(FOCUSABLE);
      first?.focus();
      const onKey = (e: globalThis.KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close(true);
        }
      };
      document.addEventListener("keydown", onKey);
      // Widening to the rail/sidebar layout ends the drawer.
      const wide = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 48rem)") : null;
      const onWide = () => {
        if (wide?.matches) close(false);
      };
      wide?.addEventListener?.("change", onWide);
      const overflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.removeEventListener("keydown", onKey);
        wide?.removeEventListener?.("change", onWide);
        document.body.style.overflow = overflow;
      };
    }
    if (restoreFocus.current) {
      restoreFocus.current = false;
      menuRef.current?.focus();
    }
  }, [open, close]);

  // Keep Tab inside the open drawer.
  function trap(e: KeyboardEvent<HTMLElement>) {
    if (!open || e.key !== "Tab") return;
    const items = Array.from(drawerRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  useEffect(() => {
    document.title = documentTitle(route, title);
  }, [title, route]);

  useRouteFocus(route);

  const crumbs = useMemo(() => {
    const list: { label: string; to?: string }[] = [];
    if (route.page === "project") {
      list.push({ label: "Logos", to: href.home() });
      list.push({ label: title ?? "Project" });
    } else {
      list.push({ label: LABELS[route.page] });
    }
    return list;
  }, [route.page, title]);

  return (
    <TitleContext.Provider value={setTitle}>
      <GlobalProgress />
      <a
        href="#main"
        className={cn(
          "sr-only rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink no-underline shadow-pop focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[80]",
        )}
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Skip to content
      </a>

      {open && (
        <div
          className="fixed inset-0 z-40 animate-fade-in bg-black/50 backdrop-blur-[1px] md:hidden"
          aria-hidden="true"
          onClick={() => close(true)}
        />
      )}

      <div className="flex min-h-dvh">
      <aside
        ref={drawerRef}
        id="app-sidebar"
        onKeyDown={trap}
        {...(open ? { role: "dialog", "aria-modal": true, "aria-label": "Menu" } : {})}
        className={cn(
          "fixed inset-y-0 left-0 z-50 w-[min(18rem,85vw)] flex-col border-r border-line bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:sticky md:top-0 md:z-30 md:flex md:h-dvh md:w-16 md:shrink-0 lg:w-64",
          open ? "flex animate-drawer-in shadow-pop md:animate-none md:shadow-none" : "hidden",
        )}
      >
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 px-4 md:max-lg:justify-center md:max-lg:px-0">
          <a
            href={href.home()}
            className="flex items-center gap-2.5 rounded-lg text-fg no-underline"
            aria-current={route.page === "home" ? "page" : undefined}
          >
            {/* Full logo in the sidebar and the drawer, the symbol alone in the md icon rail; the name is the text. */}
            <BrandWordmark height={34}className="md:max-lg:hidden" />
            <BrandSymbol size={32} className="hidden md:max-lg:block" />
            <span className="sr-only">LogoBench</span>
          </a>
          {open && (
            <button
              type="button"
              onClick={() => close(true)}
              className="grid size-9 place-items-center rounded-lg text-fg-muted hover:bg-accent-soft hover:text-accent-text pointer-coarse:size-11 md:hidden"
              aria-label="Close menu"
            >
              <IconClose />
            </button>
          )}
        </div>

        <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-2 md:max-lg:px-2">
          <p className="px-3 pb-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-fg-subtle md:max-lg:sr-only">Workspace</p>
          <ul className="flex flex-col gap-0.5">
            {NAV.map(({ page, label, to, Icon }) => {
              const current = activePage === page;
              return (
                <li key={page}>
                  <a
                    href={to}
                    title={label}
                    aria-current={current ? "page" : undefined}
                    onClick={() => {
                      // the drawer closes on the route change; focus moves to the new page's heading, not the menu button
                      if (open) restoreFocus.current = false;
                    }}
                    className={cn(
                      "group flex h-10 items-center gap-3 rounded-lg px-3 pointer-coarse:h-11 text-sm font-medium no-underline transition-colors md:max-lg:justify-center md:max-lg:px-0",
                      current ? "bg-accent-soft text-accent-text" : "text-fg-muted hover:bg-accent-soft hover:text-accent-text",
                    )}
                  >
                    <Icon className={cn("size-5", current ? "text-accent-text" : "text-fg-subtle group-hover:text-fg")} />
                    <span className="md:max-lg:sr-only">{label}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="flex shrink-0 flex-col gap-3 border-t border-line p-3 md:max-lg:px-2">
          <ThemeSwitch />
          <ShortcutsButton />
          <div
            className="flex items-center gap-2.5 rounded-lg px-2 py-1 md:max-lg:justify-center md:max-lg:px-0"
            title={status.title}
          >
            <span className="relative grid size-2.5 shrink-0 place-items-center" aria-hidden="true">
              <span
                className={cn("absolute inset-0 rounded-full", status.tone === "info" ? "bg-info/30" : status.tone === "success" ? "bg-success/30" : "bg-fg-subtle/30")}
              />
              <span className={cn("size-1.5 rounded-full", status.tone === "info" ? "bg-info" : status.tone === "success" ? "bg-success" : "bg-fg-subtle")} />
            </span>
            <p className="min-w-0 text-xs leading-4 text-fg-muted md:max-lg:sr-only">
              <span className="font-medium text-fg">{status.head}</span>
              <span className="block">{status.line}</span>
            </p>
          </div>
        </div>
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-line bg-canvas/85 pt-[env(safe-area-inset-top)] backdrop-blur-md supports-[backdrop-filter]:bg-canvas/70 [@media(max-height:30rem)]:static">
          <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button
              ref={menuRef}
              type="button"
              className="-ml-1.5 grid size-9 place-items-center rounded-lg text-fg-muted hover:bg-accent-soft hover:text-accent-text pointer-coarse:size-11 md:hidden"
              aria-label="Open menu"
              aria-expanded={open}
              aria-controls="app-sidebar"
              onClick={() => setOpen(true)}
            >
              <IconMenu className="size-5" />
            </button>
            <a href={href.home()} className="shrink-0 rounded-lg md:hidden" aria-label="LogoBench home">
              <BrandSymbol size={28} className="block" />
            </a>
            <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
              <ol className="flex min-w-0 items-center gap-1.5 text-sm">
                {crumbs.map((c, i) => {
                  const last = i === crumbs.length - 1;
                  return (
                    <li key={i} className={cn("flex min-w-0 items-center gap-1.5", !last && "max-sm:hidden")}>
                      {c.to ? (
                        <a href={c.to} className="truncate rounded text-fg-muted no-underline hover:text-fg">
                          {c.label}
                        </a>
                      ) : (
                        <span className="truncate font-medium text-fg" aria-current={last ? "page" : undefined}>
                          {c.label}
                        </span>
                      )}
                      {!last && <IconChevronRight className="size-4 shrink-0 text-fg-subtle" />}
                    </li>
                  );
                })}
              </ol>
            </nav>
            {route.page !== "home" && (
              <a href={href.home()} className={buttonClasses({ variant: "secondary", size: "sm" })}>
                <IconPlus className="size-4" />
                <span className="max-sm:sr-only">New logo</span>
              </a>
            )}
          </div>
        </header>

        <ConnectionBanner />
        <DemoBanner />

        {/* At least a screen tall, so the footer starts below the fold and never jumps while a page loads (CLS). */}
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto min-h-[calc(100dvh-3.5rem)] w-full max-w-6xl flex-1 px-4 py-6 focus:outline-none sm:px-6 sm:py-8 lg:px-8"
        >
          {children}
        </main>

        <footer className="mx-auto w-full max-w-6xl px-4 pb-8 text-xs text-fg-subtle sm:px-6 lg:px-8">
          <p className="border-t border-line pt-5">
            {demo ? "This is a read-only demo with invented sample brands. " : locked ? "" : "LogoBench runs locally. "}Scores are feedback from a model, not a
            verdict on your work.
          </p>
        </footer>
      </div>
      </div>
    </TitleContext.Provider>
  );
}
