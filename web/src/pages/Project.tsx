import { lazy, Suspense, useEffect, useRef, useState, type ChangeEvent } from "react";
import { api, logoUrl, takePrefetched, type ApiError, type Project as ProjectT } from "../api";
import ErrorBanner from "../components/ErrorBanner";
import ProjectTitle from "../components/ProjectTitle";
import { buttonClasses, Card, cardClasses, cn, IconUpload, Skeleton, Spinner, TabPanel, Tabs } from "../components/ui";
import { LoadError } from "../components/LoadError";
import { usePageTitle } from "../components/AppShell";
import { useApiError, useToast } from "../components/toast";
import { ACCEPT, checkFile } from "../files";
import { href, navigate, PROJECT_TABS } from "../router";
import { DemoNote, DEMO_NOTE_ID, useDemo, useDemoLock } from "../components/demo";
import ReviewTab from "./ReviewTab";

// Review is the default tab and ships with this page; the others load on first visit.
const AdvancedTab = lazy(() => import("./AdvancedTab"));
const ColorsTab = lazy(() => import("./ColorsTab"));
const TypeTab = lazy(() => import("./TypeTab"));
const MockupsTab = lazy(() => import("./MockupsTab"));
const ExportTab = lazy(() => import("./ExportTab"));
const IdentityTab = lazy(() => import("./IdentityTab"));

export const TABS = PROJECT_TABS;

export default function Project({ id, tab }: { id: string; tab: string }) {
  const [project, setProject] = useState<ProjectT | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [uploading, setUploading] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const report = useApiError();
  const toast = useToast();
  const { demo, locked } = useDemo();
  const lock = useDemoLock();
  const uploadingRef = useRef(false); // double-submit guard (state updates are async)
  const idRef = useRef(id);
  const active = TABS.some((t) => t.id === tab) ? tab : "review";
  usePageTitle(project?.name);

  useEffect(() => {
    let live = true;
    idRef.current = id;
    setProject(null);
    setError(null);
    setRenaming(false);
    (takePrefetched<ProjectT>(`project:${id}`) ?? api.getProject(id)).then(
      (p) => live && setProject(p),
      (e) => live && setError(report(e)),
    );
    return () => {
      live = false;
    };
  }, [id, report, attempt]);

  async function onNewVersion(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = ""; // choosing the same file again still fires change
    if (!file || uploadingRef.current) return;
    const problem = checkFile(file);
    if (problem) {
      setError(report(problem));
      return;
    }
    const forId = id;
    uploadingRef.current = true;
    setUploading(true);
    setError(null);
    try {
      const updated = await api.addVersion(forId, file);
      if (idRef.current === forId) {
        setProject(updated);
        toast.success("New version uploaded.", "The tabs now show the latest version.");
      }
    } catch (err) {
      if (idRef.current === forId) setError(report(err));
    } finally {
      uploadingRef.current = false;
      setUploading(false);
    }
  }

  /** PATCH the name; true on success. Errors are toasted and the editor stays open. */
  async function onRename(name: string): Promise<boolean> {
    const forId = id;
    try {
      const updated = await api.renameProject(forId, name);
      if (idRef.current !== forId) return true;
      setProject(updated);
      setRenaming(false);
      toast.success(`Renamed to “${updated.name}”.`, "Mockups, the identity page and exports now use this name.");
      return true;
    } catch (err) {
      if (idRef.current === forId) report(err, { title: "Could not rename" });
      return false;
    }
  }

  /** Opens the title editor (also from the Mockups tab); focusing its input scrolls it into view. */
  function startRename() {
    setRenaming(true);
  }

  function select(tabId: string) {
    navigate(href.project(id, tabId));
  }

  if (!project) {
    return (
      <div className="flex flex-col gap-6">
        <ErrorBanner error={error} onDismiss={() => setError(null)} />
        {error ? (
          error.code === "NOT_FOUND" ? (
            <NotFoundProject />
          ) : (
            <LoadError what="this logo" onRetry={() => setAttempt((n) => n + 1)} />
          )
        ) : (
          <ProjectSkeleton />
        )}
      </div>
    );
  }

  const latest = project.versions[project.versions.length - 1];

  return (
    <div className="flex flex-col gap-6">
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <Card as="header" padding="none" className="flex flex-col gap-5 p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="relative size-20 shrink-0 overflow-hidden rounded-xl border border-line bg-logo-canvas sm:size-24">
          <img
            src={logoUrl(project.id, latest?.id)}
            alt={`${project.name} logo`}
            width={96}
            height={96}
            decoding="async"
            className="absolute inset-0 size-full object-contain p-2.5"
          />
        </div>
        <div className="min-w-0 flex-1">
          <ProjectTitle
            name={project.name}
            editing={renaming}
            onStart={startRename}
            onCancel={() => setRenaming(false)}
            onSave={onRename}
          />
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
            {latest && <span className="max-w-full truncate">{latest.originalName}</span>}
            {latest && <span aria-hidden="true">·</span>}
            <span>
              {project.versions.length} {project.versions.length === 1 ? "version" : "versions"}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-1.5 sm:max-w-[15rem] sm:items-end sm:text-right">
          <input
            id="new-version-file"
            className="sr-only peer"
            type="file"
            accept={ACCEPT}
            disabled={uploading || locked}
            aria-describedby={locked ? DEMO_NOTE_ID : undefined}
            onChange={onNewVersion}
          />
          <label
            htmlFor="new-version-file"
            title={lock.title}
            className={cn(
              buttonClasses({ variant: "secondary" }),
              "cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
              uploading && "pointer-events-none opacity-55",
              locked && "cursor-not-allowed opacity-55 hover:border-line-strong hover:bg-surface hover:text-fg",
            )}
            aria-busy={uploading}
          >
            {uploading ? (
              <>
                <Spinner />
                Uploading…
              </>
            ) : (
              <>
                <IconUpload className="size-4" />
                Upload new version
              </>
            )}
          </label>
          {locked ? (
            <DemoNote />
          ) : (
            <p className="text-xs text-fg-muted">SVG, PNG, JPG or WebP, up to 10 MB. Tabs refresh for the new version.</p>
          )}
        </div>
      </Card>

      <div className="sticky top-14 z-20 -mt-2 border-b border-line bg-canvas/85 backdrop-blur-md">
        <Tabs items={TABS} active={active} onSelect={select} label="Project sections" className="-ml-3" />
      </div>

      <TabPanel id={`panel-${active}`} labelledBy={`tab-${active}`}>
        <Suspense fallback={<Skeleton label="Loading…" lines={4} />}>
          <TabContent tab={active} project={project} onRename={startRename} />
        </Suspense>
      </TabPanel>
    </div>
  );
}

/** Keyed by project + version id so a tab never shows (or receives late responses for) another project's or an older version's data. */
function TabContent({ tab, project, onRename }: { tab: string; project: ProjectT; onRename: () => void }) {
  const key = `${project.id}:${project.versions[project.versions.length - 1]?.id ?? ""}`;
  const projectId = project.id;
  switch (tab) {
    case "advanced":
      return <AdvancedTab key={key} projectId={projectId} />;
    case "colors":
      return <ColorsTab key={key} projectId={projectId} />;
    case "type":
      return <TypeTab key={key} projectId={projectId} />;
    case "mockups":
      return (
        <MockupsTab
          key={key}
          projectId={projectId}
          versionId={project.versions[project.versions.length - 1]?.id}
          projectName={project.name}
          onRename={onRename}
        />
      );
    case "export":
      return <ExportTab key={key} project={project} />;
    case "identity":
      return <IdentityTab key={key} projectId={projectId} />;
    default:
      return <ReviewTab key={key} projectId={projectId} />;
  }
}

/** Same footprint as the loaded header card and tab bar, so nothing jumps when the project arrives. */
function ProjectSkeleton() {
  return (
    <div className="flex flex-col gap-6" role="status">
      <span className="sr-only">Loading project…</span>
      <div aria-hidden="true" className={cn(cardClasses, "flex flex-col gap-5 p-4 sm:flex-row sm:items-center sm:p-5")}>
        <span className="block size-20 shrink-0 animate-pulse rounded-xl bg-muted-bg sm:size-24" />
        <span className="flex min-w-0 flex-1 flex-col gap-2">
          <span className="block h-8 w-1/2 max-w-64 animate-pulse rounded-md bg-muted-bg sm:h-9" />
          <span className="block h-5 w-1/3 max-w-48 animate-pulse rounded bg-muted-bg" />
        </span>
        <span className="flex shrink-0 flex-col gap-1.5 sm:items-end">
          <span className="block h-10 w-48 animate-pulse rounded-lg bg-muted-bg" />
          <span className="block h-4 w-56 max-w-full animate-pulse rounded bg-muted-bg" />
        </span>
      </div>
      <div aria-hidden="true" className="-mt-2 flex h-[2.8125rem] items-center gap-6 border-b border-line">
        {[56, 72, 52, 40, 64].map((w) => (
          <span key={w} className="block h-4 animate-pulse rounded bg-muted-bg" style={{ width: w }} />
        ))}
      </div>
      <div aria-hidden="true" className="flex flex-col gap-3">
        <span className="block h-7 w-32 animate-pulse rounded-md bg-muted-bg" />
        <span className="block h-4 w-full animate-pulse rounded bg-muted-bg" />
        <span className="block h-4 w-3/5 animate-pulse rounded bg-muted-bg" />
      </div>
    </div>
  );
}

function NotFoundProject() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-3 py-10 text-center">
      <h1 className="text-xl font-semibold tracking-tight text-fg">This logo is not here</h1>
      <p className="text-[0.9375rem] leading-relaxed text-fg-muted">
        It may have been removed, or the link is incomplete. Your other logos are still on the Logos page.
      </p>
      <a href={href.home()} className={buttonClasses({ variant: "primary" })}>
        Back to your logos
      </a>
    </div>
  );
}
