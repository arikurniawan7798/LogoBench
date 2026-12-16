import { useEffect, useId, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { api, logoUrl, type ApiError, type Project, type PublicSettings } from "../api";
import ErrorBanner from "../components/ErrorBanner";
import {
  Badge,
  Button,
  Callout,
  Card,
  cardClasses,
  cn,
  EmptyState,
  IconAlert,
  IconCheck,
  IconClose,
  IconCompass,
  IconImage,
  IconLock,
  IconLogos,
  IconSearch,
  IconUpload,
  Input,
  PageHeader,
  Skeleton,
} from "../components/ui";
import { useApiError } from "../components/toast";
import { href, navigate } from "../router";
import { ACCEPT, checkFile } from "../files";
import { DemoNote, DEMO_NOTE_ID, useDemo, useDemoLock } from "../components/demo";
import { dismissTour, filterProjects, FILTER_MIN, homeCards, keyStatus, README_URL, tourDismissed, type KeyStatus } from "../onboarding";
import { LoadError } from "../components/LoadError";

export default function Home() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [hideTour, setHideTour] = useState(tourDismissed);
  const [query, setQuery] = useState("");
  const report = useApiError();
  const { demo, locked } = useDemo();
  const lock = useDemoLock();

  useEffect(() => {
    let live = true;
    setLoadFailed(false);
    api.listProjects().then(
      (list) => live && setProjects([...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      (e) => {
        if (!live) return;
        setProjects([]);
        setLoadFailed(true);
        setError(report(e));
      },
    );
    return () => {
      live = false;
    };
  }, [report, attempt]);

  // Local mode: is an AI provider set up? (Only a yes/no comes back; the key itself never reaches the browser.)
  useEffect(() => {
    if (locked) return;
    let live = true;
    api.getSettings().then(
      (s) => live && setSettings(s),
      () => {
        /* the key check is a hint only; the page works without it */
      },
    );
    return () => {
      live = false;
    };
  }, [locked]);

  const key = keyStatus(settings);
  const loaded = projects !== null && !loadFailed;
  const cards = homeCards({ demo, locked, projectCount: loaded ? projects.length : -1, key, tourDismissed: hideTour });
  const shown = projects ? filterProjects(projects, query) : [];
  const showFilter = !!projects && projects.length >= FILTER_MIN;

  function pick(f: File | undefined) {
    if (!f) return;
    const problem = checkFile(f);
    setError(problem ? report(problem) : null);
    setFile(problem ? null : f);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (locked) return;
    pick(e.dataTransfer.files?.[0]);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file) {
      setError(report({ code: "BAD_REQUEST", message: "Choose a logo file first." }));
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const project = await api.createProject(file, name);
      navigate(href.project(project.id, "review"));
    } catch (err) {
      setError(report(err));
      setUploading(false);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        id="home-title"
        title="Put a logo on the bench"
        description={
          demo ? (
            <p>
              Upload a mark to get a structured critique, then work up its colors, type and mockups. This demo shows invented sample
              brands: open one to browse its review, palette, type, mockups and exports.
            </p>
          ) : (
            <p>
              Upload a mark to get a structured critique, then work up its colors, type and mockups. Everything stays on this machine
              except the image sent to the AI provider you choose in Settings.
            </p>
          )
        }
      />

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      {/* Shown from the first paint in the demo (links fill in when the list arrives), so nothing below it moves. */}
      {cards.tour && !loadFailed && (
        <DemoTour
          first={projects?.[0] ?? null}
          onDismiss={() => {
            dismissTour();
            setHideTour(true);
          }}
        />
      )}
      {loaded && cards.welcome && <Welcome keyStatus={key} provider={settings?.provider} />}
      {loaded && cards.keyWarning && (
        <Callout tone="warn" title="AI features need an API key">
          <p className="text-fg-muted">
            Reviews and AI suggestions will not run until the server has the selected provider&rsquo;s key in <code>.env</code> (or you
            switch to a local Ollama model). Saved
            results, mockups and exports keep working. <a href={href.settings()}>Set up a key in Settings</a>.
          </p>
        </Callout>
      )}

      <Card as="form" padding="none" className="overflow-hidden" onSubmit={onSubmit} aria-labelledby="upload-title">
        <h2 id="upload-title" className="sr-only">
          Upload a logo
        </h2>
        <div className="p-4 sm:p-5">
          <div
            className={cn(
              "relative rounded-xl border-2 border-dashed transition-colors duration-150",
              "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ring",
              locked
                ? "border-line-strong bg-subtle opacity-70"
                : dragging
                ? "border-accent bg-accent-soft"
                : file
                  ? "border-accent-line bg-accent-soft/50"
                  : "border-line-strong bg-subtle hover:border-accent hover:bg-accent-soft/60",
            )}
            onDragOver={(e) => {
              e.preventDefault();
              if (!locked) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <input
              id="logo-file"
              className="sr-only"
              type="file"
              accept={ACCEPT}
              disabled={locked}
              aria-describedby={locked ? DEMO_NOTE_ID : undefined}
              onChange={(e) => pick(e.target.files?.[0])}
            />
            <label
              htmlFor="logo-file"
              title={lock.title}
              className={cn("flex flex-col items-center gap-3 px-6 py-10 text-center sm:py-14", locked ? "cursor-not-allowed" : "cursor-pointer")}
            >
              <span
                className={cn(
                  "grid size-14 place-items-center rounded-2xl shadow-card transition-transform duration-150",
                  dragging ? "scale-110 bg-accent text-accent-ink" : "bg-surface text-accent-text ring-1 ring-line",
                )}
              >
                {demo ? <IconLock className="size-6" /> : file ? <IconImage className="size-6" /> : <IconUpload className="size-6" />}
              </span>
              {demo ? (
                <>
                  <span className="text-base font-semibold text-fg">Uploads are off in this demo</span>
                  <span className="max-w-md text-sm text-fg-muted">
                    Browse the sample logos below. Run LogoBench on your own machine to review your own logos.
                  </span>
                </>
              ) : (
                <>
                  <span className="max-w-full break-all text-base font-semibold text-fg">
                    {dragging ? "Drop to choose this file" : file ? file.name : "Drop a logo here"}
                  </span>
                  <span className="text-sm text-fg-muted">
                    {file ? "Choose a different file" : <span className="font-medium text-accent-text">or choose a logo file</span>} · SVG,
                    PNG, JPG or WebP, up to 10 MB
                  </span>
                </>
              )}
            </label>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-line bg-subtle/60 px-4 py-4 sm:flex-row sm:items-end sm:px-5">
          <Input
            id="project-name"
            label="Project name (optional)"
            wrapperClassName="flex-1"
            type="text"
            value={name}
            maxLength={120}
            placeholder="Defaults to the file name"
            disabled={locked}
            onChange={(e) => setName(e.target.value)}
          />
          <DemoNote className="sm:mb-2.5" />
          <Button
            type="submit"
            variant="primary"
            disabled={!file}
            loading={uploading}
            loadingText="Uploading…"
            icon={<IconUpload className="size-4" />}
            {...lock}
          >
            Upload logo
          </Button>
        </div>
      </Card>

      <section aria-labelledby="history-title" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
          <div className="flex items-center gap-2">
            <h2 id="history-title" className="text-lg font-semibold tracking-tight">
              {demo ? "Sample logos" : "Your logos"}
            </h2>
            {loaded && projects.length > 0 && <Badge>{projects.length}</Badge>}
          </div>
          {showFilter && <FilterField value={query} onChange={setQuery} total={projects.length} shown={shown.length} />}
        </div>
        {projects === null && <Skeleton label="Loading your logos…" lines={3} variant="cards" />}
        {loadFailed && <LoadError what="your logos" onRetry={() => setAttempt((n) => n + 1)} />}
        {loaded && projects.length === 0 && (
          <EmptyState icon={<IconLogos />} title="No logos yet">
            Upload one above and it will show up here, with its reviews and identity work.
          </EmptyState>
        )}
        {loaded && projects.length > 0 && shown.length === 0 && (
          <EmptyState
            icon={<IconSearch />}
            title={<>No logos match &ldquo;{query.trim()}&rdquo;</>}
            action={
              <Button size="sm" onClick={() => setQuery("")}>
                Clear filter
              </Button>
            }
          >
            Try part of the name, or clear the filter to see all {projects.length} logos.
          </EmptyState>
        )}
        {loaded && shown.length > 0 && (
          <ul aria-label={demo ? "Sample logos" : "Your logos"} className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] sm:gap-4">
            {shown.map((p) => {
              const latest = p.versions[p.versions.length - 1];
              return (
                <li key={p.id}>
                  <a
                    className={cn(
                      cardClasses,
                      "group flex h-full flex-col overflow-hidden no-underline transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-0.5 hover:border-accent-line hover:shadow-pop",
                    )}
                    href={href.project(p.id)}
                  >
                    <span className="relative block aspect-[4/3] border-b border-line bg-logo-canvas">
                      <img
                        src={logoUrl(p.id, latest?.id)}
                        alt=""
                        width={320}
                        height={240}
                        loading="lazy"
                        decoding="async"
                        className="absolute inset-0 size-full object-contain p-4 transition-transform sm:p-7 duration-200 group-hover:scale-[1.03]"
                      />
                    </span>
                    <span className="flex flex-1 flex-col gap-1 p-3 sm:p-4">
                      <span className="truncate font-semibold text-fg group-hover:text-accent-text">{p.name}</span>
                      <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-fg-muted">
                        <span>{new Date(p.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</span>
                        <span className="rounded-full bg-muted-bg px-2 py-0.5 font-medium">
                          {p.versions.length} {p.versions.length === 1 ? "version" : "versions"}
                        </span>
                      </span>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ---------- onboarding ---------- */

function Step({ n, done, warn, title, children }: { n: number; done?: boolean; warn?: boolean; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3.5">
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold",
          done
            ? "bg-success-soft text-success ring-1 ring-success-line"
            : warn
              ? "bg-warn-soft text-warn ring-1 ring-warn-line"
              : "bg-surface text-accent-text ring-1 ring-accent-line",
        )}
        aria-hidden="true"
      >
        {done ? <IconCheck className="size-4" /> : warn ? <IconAlert className="size-4" /> : n}
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <p className="text-sm font-semibold text-fg">
          <span className="sr-only">
            Step {n}
            {done ? " (done)" : ""}:{" "}
          </span>
          {title}
        </p>
        <div className="mt-1 flex flex-col gap-1 text-sm leading-6 text-fg-muted">{children}</div>
      </div>
    </li>
  );
}

/** Local first run: what to do, in order, with the server's key status as step 1. */
function Welcome({ keyStatus: key, provider }: { keyStatus: KeyStatus; provider?: string }) {
  const id = useId();
  return (
    <Card as="section" aria-labelledby={id} className="relative overflow-hidden">
      <span className="absolute inset-x-0 top-0 h-1 bg-accent" aria-hidden="true" />
      <h2 id={id} className="text-lg font-semibold tracking-tight text-fg">
        Welcome to LogoBench
      </h2>
      <p className="mt-1 text-sm text-fg-muted">Three steps from an empty bench to a client-ready identity.</p>
      <ol className="mt-5 flex flex-col gap-4">
        <Step n={1} done={key === "ok"} warn={key === "missing"} title="Add an AI key">
          {key === "ok" ? (
            <p>
              {provider === "ollama"
                ? "Using a local Ollama model: no key needed."
                : provider === "cloudflare"
                  ? "Your Cloudflare Workers AI credentials are configured on the server."
                  : provider === "openai-compatible"
                    ? "Your OpenAI-compatible provider is configured on the server."
                    : "Your Gemini API key is configured on the server."}
            </p>
          ) : key === "missing" ? (
            <>
              <p className="font-medium text-warn">No API key configured yet.</p>
              {provider === "cloudflare" ? (
                <p>
                  Put <code>CLOUDFLARE_ACCOUNT_ID=…</code> and <code>CLOUDFLARE_API_TOKEN=…</code> in the <code>.env</code> file at the
                  project root and restart the server, or pick another provider in Settings.
                </p>
              ) : provider === "openai-compatible" ? (
                <p>
                  Put <code>OPENAI_COMPAT_API_KEY=…</code> in the <code>.env</code> file at the project root and restart the server, or
                  pick another provider in Settings.
                </p>
              ) : (
                <p>
                  Put <code>GEMINI_API_KEY=…</code> in the <code>.env</code> file at the project root and restart the server (a free-tier
                  key works), or switch to a local Ollama model.
                </p>
              )}
              <p className="flex flex-wrap gap-x-4 gap-y-1">
                <a href={href.settings()}>Open Settings</a>
                <a href={README_URL} target="_blank" rel="noopener noreferrer">
                  Setup steps in the README
                </a>
              </p>
            </>
          ) : (
            <p>Checking the server&rsquo;s AI setup…</p>
          )}
        </Step>
        <Step n={2} title="Upload a logo">
          <p>Drop an SVG, PNG, JPG or WebP in the box below. An SVG also unlocks the recolored and vector exports.</p>
        </Step>
        <Step n={3} title="Explore the tabs">
          <p>Review scores the mark; Colors, Type and Mockups build the identity; Export and Identity hand you the files.</p>
        </Step>
      </ol>
    </Card>
  );
}

const TOUR = [
  { tab: "review", label: "Review", note: "five scores with reasons and a brand-personality read" },
  { tab: "colors", label: "Colors", note: "the palette in roles, with HEX, RGB, CMYK and contrast" },
  { tab: "mockups", label: "Mockups", note: "website, phone, app icon, favicon and business card" },
  { tab: "identity", label: "Identity zip", note: "download the offline one-page brand identity" },
  { tab: "advanced", label: "PDF report", note: "on the Advanced tab, with fixes and a checklist" },
] as const;

/** The read-only demo: what to click, linked straight into the newest sample logo. Dismissible (remembered). */
function DemoTour({ first, onDismiss }: { first: Project | null; onDismiss: () => void }) {
  const id = useId();
  return (
    <Card as="section" aria-labelledby={id} className="relative overflow-hidden">
      <span className="absolute inset-x-0 top-0 h-1 bg-accent" aria-hidden="true" />
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-text" aria-hidden="true">
          <IconCompass className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={id} className="text-base font-semibold tracking-tight text-fg">
            How to explore this demo
          </h2>
          <p className="mt-0.5 text-sm text-fg-muted">
            Open any sample logo below, or jump straight into the newest one:
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="-mr-2 -mt-1.5 grid size-9 shrink-0 place-items-center rounded-lg text-fg-muted hover:bg-accent-soft hover:text-accent-text pointer-coarse:size-11"
          aria-label="Hide this guide"
          title="Hide this guide"
        >
          <IconClose className="size-4" />
        </button>
      </div>
      <ol className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {TOUR.map((t, i) => (
          <li key={t.tab} className="flex items-start gap-2.5 rounded-lg border border-line bg-subtle px-3 py-2.5 text-sm">
            <span
              className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-accent text-[0.6875rem] font-semibold text-accent-ink"
              aria-hidden="true"
            >
              {i + 1}
            </span>
            <span className="min-w-0 leading-5">
              {first ? <a href={href.project(first.id, t.tab)}>{t.label}</a> : <span className="font-medium text-fg">{t.label}</span>}
              <span className="text-fg-muted">: {t.note}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs leading-5 text-fg-muted">
        Everything is read-only here: browse freely and download the files.{" "}
        <span className="pointer-coarse:hidden">
          Press <kbd className="rounded border border-line-strong bg-surface px-1 font-sans">?</kbd> for keyboard shortcuts.
        </span>
      </p>
    </Card>
  );
}

/** Client-side filter over the logo grid (shown from FILTER_MIN logos). "/" focuses it; Esc clears it. */
function FilterField({ value, onChange, total, shown }: { value: string; onChange: (v: string) => void; total: number; shown: number }) {
  return (
    <div className="flex w-full items-center gap-3 sm:ml-auto sm:w-auto">
      <div className="relative w-full sm:w-64">
        <IconSearch className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-fg-subtle" />
        <Input
          id="logo-filter"
          type="search"
          label="Filter logos"
          hideLabel
          placeholder="Filter logos…"
          autoComplete="off"
          spellCheck={false}
          data-shortcut-search=""
          aria-keyshortcuts="/"
          className="pl-9"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && value) {
              e.preventDefault();
              onChange("");
            }
          }}
        />
      </div>
      <p className="shrink-0 text-xs tabular-nums text-fg-muted" aria-live="polite">
        {value.trim() ? `${shown} of ${total} logos` : <span className="max-sm:hidden pointer-coarse:hidden">Press / to filter</span>}
      </p>
    </div>
  );
}
