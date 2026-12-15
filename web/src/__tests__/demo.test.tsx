import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { BANNER_KEY, DemoBanner, DemoProvider, type DemoState } from "../components/demo";
import Home from "../pages/Home";
import Project from "../pages/Project";
import ReviewTab from "../pages/ReviewTab";
import AdvancedTab from "../pages/AdvancedTab";
import ColorsTab from "../pages/ColorsTab";
import TypeTab from "../pages/TypeTab";
import IdentityTab from "../pages/IdentityTab";
import ComparePage from "../pages/ComparePage";
import FormsPage from "../pages/FormsPage";
import Settings from "../pages/Settings";
import ToolsPage from "../pages/ToolsPage";
import { AppShell } from "../components/AppShell";

type Handler = () => { status: number; body: unknown };
/** Stubs global fetch: "METHOD /path" -> handler. Unknown routes fail the test loudly. */
function mockFetch(routes: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    const key = `${(init?.method ?? "GET").toUpperCase()} ${url}`;
    const handler = routes[key];
    if (!handler) throw new Error(`Unexpected fetch: ${key}`);
    const { status, body } = handler();
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const ok = (body: unknown) => () => ({ status: 200, body });
const notFound = () => ({ status: 404, body: { error: "none" } });

const DEMO: DemoState = { demo: true, repoUrl: "https://github.com/arikurniawan7798/LogoBench" };
const inDemo = (ui: ReactNode) => render(<DemoProvider value={DEMO}>{ui}</DemoProvider>);
const DESC = /disabled in the read-only demo/i;

/** Locked the demo way: disabled, aria-disabled, a tooltip and the shared description. */
function expectLocked(el: HTMLElement) {
  expect(el).toBeDisabled();
  expect(el).toHaveAttribute("aria-disabled", "true");
  expect(el).toHaveAttribute("title", "Disabled in the read-only demo");
  expect(el).toHaveAccessibleDescription(DESC);
}

const dims = ["readability", "originality", "balance", "scalability", "misinterpretation"] as const;
const review = {
  scores: Object.fromEntries(dims.map((d) => [d, { score: 7, reason: `${d} reason` }])),
  personality: { presence: "Calm", attitude: "Warm", formality: "Relaxed", style: "Retro", tone: "Warm", positioning: "Craft" },
  summary: "A warm emblem.",
};
const advanced = {
  ...review,
  summary: "Stored advanced summary.",
  fixes: [{ issue: "Steam strokes vanish.", fix: "Ship a small-size variant.", priority: "high" }],
  checklist: [{ item: "Works in one colour", done: true }],
  presentationIdeas: ["Show it on a cup sleeve."],
};
const swatch = (hex: string) => ({ hex, rgb: [1, 2, 3], cmyk: [0, 0, 0, 0], cmykApproximate: true });
const palette = { main: swatch("#2B4C7E"), support: [], neutral: [swatch("#111111"), swatch("#FAFAFA")], note: "n" };
const typeSys = {
  heading: "Lora",
  body: "Inter",
  scale: { web: { h1: "3rem", h2: "2rem", h3: "1.5rem", body: "1rem", small: "0.875rem" }, social: { postTitle: "64px", postBody: "32px", caption: "24px" } },
};
const project = (id: string, name: string) => ({
  id,
  name,
  createdAt: "2026-01-01T00:00:00.000Z",
  versions: [{ id: "v1", file: "v1.svg", mime: "image/svg+xml", sha256: "x", originalName: "a.svg", uploadedAt: "2026-01-01T00:00:00.000Z" }],
});
const settings = { provider: "gemini", geminiModel: "g", ollamaModel: "o", ollamaUrl: "http://127.0.0.1:11434", hasGeminiKey: false, demo: true };
const template = { id: "f1", title: "Logo brief questionnaire", questions: [{ id: "q1", text: "Company name?", type: "text" }] };

beforeEach(() => {
  window.location.hash = "";
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("DemoProvider and banner", () => {
  it("asks /api/config and shows the banner with the source link in demo mode", async () => {
    mockFetch({ "GET /api/config": ok({ demo: true, repoUrl: "https://example.com/src" }) });
    render(
      <DemoProvider>
        <DemoBanner />
      </DemoProvider>,
    );
    const banner = await screen.findByRole("region", { name: "Demo notice" });
    expect(banner).toHaveTextContent(/read-only demo with sample data.*AI actions are disabled/i);
    expect(within(banner).getByRole("link", { name: /get the source on github/i })).toHaveAttribute("href", "https://example.com/src");
  });

  it("drops a non-https source link", async () => {
    mockFetch({ "GET /api/config": ok({ demo: true, repoUrl: "javascript:alert(1)" }) });
    render(
      <DemoProvider>
        <DemoBanner />
      </DemoProvider>,
    );
    const banner = await screen.findByRole("region", { name: "Demo notice" });
    expect(within(banner).queryByRole("link")).not.toBeInTheDocument();
  });

  it("no banner outside demo mode", async () => {
    mockFetch({ "GET /api/config": ok({ demo: false }) });
    render(
      <DemoProvider>
        <DemoBanner />
        <p>app</p>
      </DemoProvider>,
    );
    expect(await screen.findByText("app")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Demo notice" })).not.toBeInTheDocument();
  });

  it("a failed or rate-limited mode check keeps controls locked and retries until the server answers", async () => {
    const replies = [
      () => ({ status: 429, body: { error: { code: "TOO_MANY_REQUESTS", message: "slow down", retryAfterSec: 1 } } }),
      () => ({ status: 503, body: { ok: false, seeding: true } }),
      ok({ demo: false }),
    ];
    let n = 0;
    const fetchMock = mockFetch({
      "GET /api/config": () => replies[Math.min(n++, replies.length - 1)]!(),
      "GET /api/projects": ok([]),
    });
    render(
      <DemoProvider retryBaseMs={20}>
        <DemoBanner />
        <Home />
      </DemoProvider>,
    );
    // Unknown mode: no demo banner, but nothing writable either.
    const upload = await screen.findByRole("button", { name: /upload logo/i });
    expect(upload).toHaveAttribute("aria-disabled", "true");
    expect(upload).toHaveAccessibleDescription(/unavailable until the server answers/i);
    expect(document.getElementById("logo-file")).toBeDisabled();
    expect(screen.queryByRole("region", { name: "Demo notice" })).not.toBeInTheDocument();
    // After the retries the server says: normal mode.
    await waitFor(() => expect(document.getElementById("logo-file")).toBeEnabled());
    expect(screen.getByRole("button", { name: /upload logo/i })).not.toHaveAttribute("aria-disabled");
    expect(fetchMock.mock.calls.filter(([u]) => u === "/api/config")).toHaveLength(3);
  });

  it("a failed check that later says demo shows the demo UI", async () => {
    let n = 0;
    mockFetch({ "GET /api/config": () => (n++ === 0 ? { status: 500, body: { error: "x" } } : { status: 200, body: { demo: true } }) });
    render(
      <DemoProvider retryBaseMs={20}>
        <DemoBanner />
      </DemoProvider>,
    );
    expect(await screen.findByRole("region", { name: "Demo notice" })).toBeInTheDocument();
  });

  it("dismissing hides it for this tab session (sessionStorage); a fresh session shows it again", async () => {
    const { unmount } = inDemo(<DemoBanner />);
    await userEvent.click(screen.getByRole("button", { name: "Dismiss demo notice" }));
    expect(screen.queryByRole("region", { name: "Demo notice" })).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(BANNER_KEY)).toBe("1");
    unmount();
    const again = inDemo(<DemoBanner />);
    expect(screen.queryByRole("region", { name: "Demo notice" })).not.toBeInTheDocument();
    again.unmount();
    window.sessionStorage.clear();
    inDemo(<DemoBanner />);
    expect(screen.getByRole("region", { name: "Demo notice" })).toBeInTheDocument();
  });
});

describe("controls are disabled, with an explanation, in demo mode", () => {
  it("Home: the upload dropzone, name and Upload logo", async () => {
    mockFetch({ "GET /api/projects": ok([project("p1", "Halden Roasters")]) });
    inDemo(<Home />);
    // the demo guide above the grid also names the newest logo, so look inside the grid
    expect(within(await screen.findByRole("list", { name: /sample logos/i })).getByText("Halden Roasters")).toBeInTheDocument();
    expectLocked(screen.getByRole("button", { name: /upload logo/i }));
    expect(document.getElementById("logo-file")).toBeDisabled();
    expect(document.getElementById("logo-file")).toHaveAccessibleDescription(DESC);
    expect(screen.getByLabelText(/project name/i)).toBeDisabled();
    expect(screen.getAllByText(/disabled in the read-only demo|uploads are off in this demo/i).length).toBeGreaterThan(0);
  });

  it("Project header: Rename and Upload new version", async () => {
    mockFetch({ "GET /api/projects/p1": ok(project("p1", "Halden")), "GET /api/projects/p1/review": ok({ result: review, cached: true, createdAt: "2026-01-01T00:00:00Z" }) });
    inDemo(<Project id="p1" tab="review" />);
    expectLocked(await screen.findByRole("button", { name: /rename logo/i }));
    const file = document.getElementById("new-version-file")!;
    expect(file).toBeDisabled();
    expect(file).toHaveAccessibleDescription(DESC);
    expectLocked(await screen.findByRole("button", { name: /re-run/i }));
  });

  it("Review: Run review on an empty project", async () => {
    mockFetch({ "GET /api/projects/p1/review": notFound });
    inDemo(<ReviewTab projectId="p1" />);
    expectLocked(await screen.findByRole("button", { name: /run review/i }));
  });

  it("Advanced: shows the stored review; run, brief save and form fill are locked", async () => {
    mockFetch({
      "GET /api/projects/p1/advanced": ok({ result: advanced, cached: true, createdAt: "2026-01-01T00:00:00Z" }),
      "GET /api/projects/p1/brief": ok({ text: "Brief", free: "Brief" }),
      "GET /api/projects/p1/forms": ok([]),
      "GET /api/forms": ok([template]),
    });
    const user = userEvent.setup();
    inDemo(<AdvancedTab projectId="p1" />);
    expect(await screen.findByText("Stored advanced summary.")).toBeInTheDocument();
    expect(screen.getByText("Steam strokes vanish.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /download pdf report/i })).toHaveAttribute("href", "/api/projects/p1/report.pdf");
    expectLocked(screen.getByRole("button", { name: /re-run/i }));
    expectLocked(await screen.findByRole("button", { name: /save brief/i }));
    expect(screen.getByLabelText(/notes about the client/i)).toHaveAttribute("readonly");
    await user.selectOptions(screen.getByLabelText(/fill in a template/i), "f1");
    expectLocked(screen.getByRole("button", { name: /add answers to brief/i }));
  });

  it("Colors: Suggest with AI and every Edit", async () => {
    mockFetch({ "GET /api/projects/p1/colors": ok(palette) });
    inDemo(<ColorsTab projectId="p1" />);
    expectLocked(await screen.findByRole("button", { name: /suggest with ai/i }));
    for (const b of screen.getAllByRole("button", { name: /^edit /i })) expectLocked(b);
  });

  it("Type: Suggest with AI and Save fonts", async () => {
    mockFetch({ "GET /api/projects/p1/type": ok(typeSys) });
    inDemo(<TypeTab projectId="p1" />);
    expectLocked(await screen.findByRole("button", { name: /suggest with ai/i }));
    expectLocked(screen.getByRole("button", { name: /save fonts/i }));
    expect(screen.getByLabelText(/^heading/i)).toHaveAttribute("readonly");
  });

  it("Identity: Create identity is locked; the identity zip can be downloaded directly", async () => {
    inDemo(<IdentityTab projectId="p1" />);
    expectLocked(screen.getByRole("button", { name: /create identity/i }));
    expect(screen.getByRole("link", { name: /download identity page/i })).toHaveAttribute("href", "/api/projects/p1/identity.zip");
  });

  it("Compare: Compare logos and Delete are locked, past comparisons still open", async () => {
    mockFetch({
      "GET /api/projects": ok([project("a", "A"), project("b", "B")]),
      "GET /api/compares": ok([{ id: "c1", createdAt: "2026-01-01T00:00:00Z", projectIds: ["a", "b"], winnerProjectId: "a" }]),
    });
    inDemo(<ComparePage />);
    expectLocked(await screen.findByRole("button", { name: /compare logos/i }));
    expectLocked(screen.getByRole("button", { name: /delete comparison/i }));
    expect(screen.getByRole("button", { name: /^open$/i })).toBeEnabled();
  });

  it("Forms: New template, Delete and Save are locked; a template can still be viewed", async () => {
    mockFetch({ "GET /api/forms": ok([template]) });
    const user = userEvent.setup();
    inDemo(<FormsPage />);
    expectLocked(await screen.findByRole("button", { name: /new template/i }));
    expectLocked(screen.getByRole("button", { name: /delete logo brief questionnaire/i }));
    await user.click(screen.getByRole("button", { name: /view logo brief questionnaire/i }));
    expect(screen.getByLabelText(/template title/i)).toBeDisabled();
    expectLocked(screen.getByRole("button", { name: /save template/i }));
    expect(screen.getByRole("button", { name: /close/i })).toBeEnabled();
  });

  it("Settings: Save settings is locked and the page explains that AI is off", async () => {
    mockFetch({ "GET /api/settings": ok(settings) });
    inDemo(<Settings />);
    expectLocked(await screen.findByRole("button", { name: /save settings/i }));
    expect(screen.getByText(/no AI provider is connected/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^model name/i, { selector: "#gemini-model" })).toBeDisabled();
  });

  it("Tools: both generators are locked, the page still explains them and links to the source", () => {
    inDemo(<ToolsPage />);
    expectLocked(screen.getByRole("button", { name: /download favicons/i }));
    expectLocked(screen.getByRole("button", { name: /generate background/i }));
    for (const input of [document.getElementById("favicon-file"), document.getElementById("bg-logo"), document.getElementById("bg-width")]) {
      expect(input).toBeDisabled();
    }
    expect(screen.getByText(/switched off in this read-only demo/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /readme on github/i })).toHaveAttribute("href", DEMO.repoUrl);
    expect(screen.getByText(/favicon\.ico \(16, 32 and 48 px\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/2 MB/)).not.toBeInTheDocument();
  });
});

describe("while the server mode is unknown", () => {
  const unknown = (ui: ReactNode) => render(<DemoProvider value={{ demo: false, unknown: true }}>{ui}</DemoProvider>);
  it("the sidebar and footer claim neither local nor demo", () => {
    unknown(
      <AppShell route={{ page: "tools" }}>
        <ToolsPage />
      </AppShell>,
    );
    expect(screen.queryByText(/runs locally/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/read-only demo/i)).not.toBeInTheDocument();
    expect(screen.getByText(/connecting/i)).toBeInTheDocument();
  });
  it("the Tools page makes no local claims and is locked", () => {
    unknown(<ToolsPage />);
    expect(screen.queryByText(/processed on this machine/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/up to 10 MB/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /download favicons/i })).toHaveAttribute("aria-disabled", "true");
  });
});

describe("outside demo mode nothing is disabled", () => {
  it("Home, Review, Colors, Identity and Settings keep their controls enabled and undescribed", async () => {
    mockFetch({
      "GET /api/projects": ok([]),
      "GET /api/projects/p1/review": ok({ result: review, cached: true, createdAt: "2026-01-01T00:00:00Z" }),
      "GET /api/projects/p1/colors": ok(palette),
      "GET /api/settings": ok({ ...settings, demo: undefined }),
    });
    render(
      <DemoProvider value={{ demo: false }}>
        <Home />
        <ReviewTab projectId="p1" />
        <ColorsTab projectId="p1" />
        <IdentityTab projectId="p1" />
        <Settings />
        <ToolsPage />
      </DemoProvider>,
    );
    const rerun = await screen.findByRole("button", { name: /re-run/i });
    const suggest = await screen.findByRole("button", { name: /suggest with ai/i });
    const save = await screen.findByRole("button", { name: /save settings/i });
    for (const b of [rerun, suggest, save, screen.getByRole("button", { name: /create identity/i })]) {
      expect(b).toBeEnabled();
      expect(b).not.toHaveAttribute("aria-disabled");
      expect(b).not.toHaveAttribute("title");
      expect(b).not.toHaveAccessibleDescription(DESC);
    }
    expect(document.getElementById("logo-file")).toBeEnabled();
    expect(screen.getByLabelText(/project name/i)).toBeEnabled();
    expect(screen.queryByRole("link", { name: /download identity page/i })).not.toBeInTheDocument();
    expect(screen.queryByText(DESC)).not.toBeInTheDocument();
    expect(document.getElementById("demo-disabled-note")).toBeNull();
    expect(screen.getByRole("button", { name: /download favicons/i })).toBeEnabled();
    expect(screen.getByText(/processed on this machine/i)).toBeInTheDocument();
  });
});
