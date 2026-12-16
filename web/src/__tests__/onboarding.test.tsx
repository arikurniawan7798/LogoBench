import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Home from "../pages/Home";
import { DemoProvider } from "../components/demo";
import { filterProjects, homeCards, keyStatus, TOUR_KEY } from "../onboarding";
import type { Project, PublicSettings } from "../api";

const settings = (over: Partial<PublicSettings> = {}): PublicSettings => ({
  provider: "gemini",
  backupProvider: null,
  geminiModel: "m",
  ollamaModel: "o",
  ollamaUrl: "http://127.0.0.1:11434",
  openaiBaseUrl: "",
  openaiModel: "",
  cloudflareModel: "",
  cloudflareTransport: "openai",
  hasGeminiKey: false,
  hasOpenaiKey: false,
  hasCloudflareToken: false,
  hasCloudflareAccount: false,
  ...over,
});

const proj = (id: string, name: string, createdAt = "2026-11-20T10:00:00.000Z"): Project => ({
  id,
  name,
  createdAt,
  versions: [{ id: `${id}v`, file: "f.svg", mime: "image/svg+xml", sha256: id, originalName: "f.svg", uploadedAt: createdAt }],
});

describe("keyStatus", () => {
  it("Gemini needs a key; Ollama needs none; unknown until settings arrive", () => {
    expect(keyStatus(null)).toBe("unknown");
    expect(keyStatus(settings())).toBe("missing");
    expect(keyStatus(settings({ hasGeminiKey: true }))).toBe("ok");
    expect(keyStatus(settings({ provider: "ollama" }))).toBe("ok");
    expect(keyStatus(settings({ provider: "cloudflare", hasCloudflareToken: true }))).toBe("missing");
    expect(keyStatus(settings({ provider: "cloudflare", hasCloudflareToken: true, hasCloudflareAccount: true }))).toBe("ok");
    expect(keyStatus(settings({ provider: "openai-compatible", openaiBaseUrl: "https://openrouter.ai/api/v1" }))).toBe("missing");
    expect(keyStatus(settings({ provider: "openai-compatible", openaiBaseUrl: "https://openrouter.ai/api/v1", hasOpenaiKey: true }))).toBe("ok");
    expect(keyStatus(settings({ provider: "openai-compatible", openaiBaseUrl: "http://127.0.0.1:1234/v1" }))).toBe("ok");
  });
});

describe("homeCards", () => {
  const base = { demo: false, locked: false, projectCount: 0, key: "ok" as const, tourDismissed: false };
  it("local, no logos: the welcome; no separate key warning (the welcome shows it)", () => {
    expect(homeCards({ ...base, key: "missing" })).toEqual({ welcome: true, keyWarning: false, tour: false });
  });
  it("local with logos and no key: only the key warning", () => {
    expect(homeCards({ ...base, projectCount: 3, key: "missing" })).toEqual({ welcome: false, keyWarning: true, tour: false });
    expect(homeCards({ ...base, projectCount: 3 })).toEqual({ welcome: false, keyWarning: false, tour: false });
  });
  it("demo: the tour until dismissed, never the welcome or a key warning", () => {
    const demo = { ...base, demo: true, locked: true, projectCount: 5, key: "unknown" as const };
    expect(homeCards(demo)).toEqual({ welcome: false, keyWarning: false, tour: true });
    expect(homeCards({ ...demo, tourDismissed: true })).toEqual({ welcome: false, keyWarning: false, tour: false });
  });
  it("mode not known yet: nothing", () => {
    expect(homeCards({ ...base, locked: true, key: "missing" })).toEqual({ welcome: false, keyWarning: false, tour: false });
  });
});

describe("filterProjects", () => {
  const list = [proj("a", "Halden Roasters"), proj("b", "Café Mossgrove"), proj("c", "Kitepoint")];
  it("matches case- and accent-insensitively, ignoring surrounding spaces", () => {
    expect(filterProjects(list, "  cafe ").map((p) => p.id)).toEqual(["b"]);
    expect(filterProjects(list, "ROAST").map((p) => p.id)).toEqual(["a"]);
    expect(filterProjects(list, "").map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(filterProjects(list, "zzz")).toEqual([]);
  });
});

/* ---------- Home ---------- */

type Reply = { status: number; body: unknown };
function mockFetch(routes: Record<string, () => Reply>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const r = routes[url];
    if (!r) throw new Error(`Unexpected fetch: ${url}`);
    const { status, body } = r();
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const ok = (body: unknown) => () => ({ status: 200, body });
/** The first render of a file can be slow while the whole suite runs in parallel. */
const SLOW = { timeout: 5000 };

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("Home onboarding", () => {
  it("first run without a key: welcome with three steps and a warning that links to Settings and the README", async () => {
    mockFetch({ "/api/projects": ok([]), "/api/settings": ok(settings()) });
    render(
      <DemoProvider value={{ demo: false }}>
        <Home />
      </DemoProvider>,
    );
    const welcome = await screen.findByRole("region", { name: /welcome to logobench/i }, SLOW);
    const steps = within(welcome).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(steps[0]).toHaveTextContent(/api key/i);
    expect(steps[1]).toHaveTextContent(/upload a logo/i);
    expect(steps[2]).toHaveTextContent(/explore/i);
    await waitFor(() => expect(within(welcome).getByText(/no api key configured/i)).toBeInTheDocument());
    expect(within(welcome).getByRole("link", { name: /open settings/i })).toHaveAttribute("href", "#/settings");
    expect(within(welcome).getByRole("link", { name: /readme/i })).toHaveAttribute("href", expect.stringContaining("github.com"));
  });

  it("first run with a key: the key step is marked done", async () => {
    mockFetch({ "/api/projects": ok([]), "/api/settings": ok(settings({ hasGeminiKey: true })) });
    render(
      <DemoProvider value={{ demo: false }}>
        <Home />
      </DemoProvider>,
    );
    const welcome = await screen.findByRole("region", { name: /welcome to logobench/i }, SLOW);
    expect(await within(welcome).findByText(/key is configured/i)).toBeInTheDocument();
    expect(within(welcome).queryByText(/no api key configured/i)).not.toBeInTheDocument();
  });

  it("with logos but no key: a compact warning, no welcome", async () => {
    mockFetch({ "/api/projects": ok([proj("a", "Acme")]), "/api/settings": ok(settings()) });
    render(
      <DemoProvider value={{ demo: false }}>
        <Home />
      </DemoProvider>,
    );
    expect(await screen.findByText(/ai features need an api key/i, {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /welcome to logobench/i })).not.toBeInTheDocument();
  });

  it("demo: a dismissible 'How to explore this demo' guide with links into the first logo; no settings request", async () => {
    const fetchMock = mockFetch({ "/api/projects": ok([proj("k", "Kitepoint", "2026-11-21T00:00:00Z"), proj("h", "Halden")]) });
    const user = userEvent.setup();
    const { unmount } = render(
      <DemoProvider value={{ demo: true }}>
        <Home />
      </DemoProvider>,
    );
    const tour = await screen.findByRole("region", { name: /how to explore this demo/i }, SLOW);
    expect(within(tour).getByRole("link", { name: /review/i })).toHaveAttribute("href", "#/projects/k/review");
    expect(within(tour).getByRole("link", { name: /colors/i })).toHaveAttribute("href", "#/projects/k/colors");
    expect(within(tour).getByRole("link", { name: /mockups/i })).toHaveAttribute("href", "#/projects/k/mockups");
    expect(within(tour).getByRole("link", { name: /identity/i })).toHaveAttribute("href", "#/projects/k/identity");
    expect(within(tour).getByRole("link", { name: /pdf report/i })).toHaveAttribute("href", "#/projects/k/advanced");
    expect(fetchMock.mock.calls.some(([u]) => String(u) === "/api/settings")).toBe(false);

    await user.click(within(tour).getByRole("button", { name: /hide this guide/i }));
    expect(screen.queryByRole("region", { name: /how to explore this demo/i })).not.toBeInTheDocument();
    expect(window.localStorage.getItem(TOUR_KEY)).toBe("1");
    unmount();
    render(
      <DemoProvider value={{ demo: true }}>
        <Home />
      </DemoProvider>,
    );
    await screen.findByText("Kitepoint");
    expect(screen.queryByRole("region", { name: /how to explore this demo/i })).not.toBeInTheDocument();
  });
});

describe("Home filter", () => {
  const many = ["Acme", "Birch", "Cobalt", "Dune", "Ember", "Fjord"].map((n, i) => proj(`p${i}`, n, `2026-11-2${i}T00:00:00Z`));

  it("appears with 6 or more logos, filters the grid and offers a way out when nothing matches", async () => {
    mockFetch({ "/api/projects": ok(many), "/api/settings": ok(settings({ hasGeminiKey: true })) });
    const user = userEvent.setup();
    render(
      <DemoProvider value={{ demo: false }}>
        <Home />
      </DemoProvider>,
    );
    const field = await screen.findByRole("searchbox", { name: /filter logos/i }, SLOW);
    expect(field).toHaveAttribute("data-shortcut-search");
    await user.type(field, "co");
    const grid = screen.getByRole("list", { name: /logos/i });
    expect(within(grid).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText(/1 of 6 logos/i)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, "zzz");
    expect(screen.getByText(/no logos match/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /clear filter/i }));
    expect(field).toHaveValue("");
    expect(within(screen.getByRole("list", { name: /logos/i })).getAllByRole("listitem")).toHaveLength(6);
  });

  it("is not shown with fewer than 6 logos", async () => {
    mockFetch({ "/api/projects": ok(many.slice(0, 5)), "/api/settings": ok(settings({ hasGeminiKey: true })) });
    render(
      <DemoProvider value={{ demo: false }}>
        <Home />
      </DemoProvider>,
    );
    await screen.findByText("Acme");
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });
});

describe("homeCards while loading", () => {
  it("the demo guide is already shown while the list loads (no layout shift), but not for an empty demo", () => {
    const demo = { demo: true, locked: true, key: "unknown" as const, tourDismissed: false };
    expect(homeCards({ ...demo, projectCount: -1 }).tour).toBe(true);
    expect(homeCards({ ...demo, projectCount: 0 }).tour).toBe(false);
  });
});
