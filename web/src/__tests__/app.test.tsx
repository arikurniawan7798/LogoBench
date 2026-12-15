import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppShell, usePageTitle } from "../components/AppShell";
import { DemoProvider } from "../components/demo";
import { RouteErrorBoundary } from "../components/ErrorBoundary";
import { ShortcutsProvider } from "../components/Shortcuts";
import { ConnectionBanner } from "../components/ConnectionBanner";
import { markOffline, markOnline, serverReachable } from "../connection";
import App from "../App";
import type { Route } from "../router";

const LOCAL = { demo: false };

function Page({ title, heading }: { title?: string; heading: string }) {
  usePageTitle(title);
  return <h1>{heading}</h1>;
}

function shell(route: Route, child: JSX.Element) {
  return (
    <DemoProvider value={LOCAL}>
      <ShortcutsProvider route={route}>
        <AppShell route={route}>{child}</AppShell>
      </ShortcutsProvider>
    </DemoProvider>
  );
}

beforeEach(() => {
  window.location.hash = "";
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo; // jsdom does not implement it
  markOnline();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("document title", () => {
  it("names the page, and a project page by project and tab", () => {
    const { rerender } = render(shell({ page: "compare" }, <Page heading="Compare" />));
    expect(document.title).toBe("Compare – LogoBench");
    rerender(shell({ page: "project", id: "p1", tab: "mockups" }, <Page title="Harbor & Co." heading="Harbor & Co." />));
    expect(document.title).toBe("Harbor & Co. · Mockups – LogoBench");
    rerender(shell({ page: "home" }, <Page heading="Put a logo on the bench" />));
    expect(document.title).toBe("Logos – LogoBench");
  });
});

describe("focus on navigation", () => {
  it("moves focus to the new page's heading and announces the title; not on the first load or a tab switch", async () => {
    const { rerender } = render(shell({ page: "home" }, <Page heading="Logos page" />));
    expect(screen.getByRole("heading", { name: "Logos page" })).not.toHaveFocus();

    rerender(shell({ page: "compare" }, <Page heading="Compare page" />));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Compare page" })).toHaveFocus());
    await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent("Compare – LogoBench"));

    rerender(shell({ page: "project", id: "p1", tab: "review" }, <Page title="Acme" heading="Acme" />));
    const h = screen.getByRole("heading", { name: "Acme" });
    await waitFor(() => expect(h).toHaveFocus());
    const tab = document.createElement("button");
    document.body.appendChild(tab);
    tab.focus();
    rerender(shell({ page: "project", id: "p1", tab: "colors" }, <Page title="Acme" heading="Acme" />));
    await new Promise((r) => setTimeout(r, 150));
    expect(tab).toHaveFocus();
    tab.remove();
  });
});

describe("RouteErrorBoundary", () => {
  function Boom(): JSX.Element {
    throw new Error("kaboom: secret stack detail");
  }

  it("shows a friendly fallback with Reload and Go home, never the error text, and resets on navigation", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(
      <RouteErrorBoundary resetKey="a">
        <Boom />
      </RouteErrorBoundary>,
    );
    expect(screen.getByRole("heading", { name: /something went wrong/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reload/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go to your logos/i })).toHaveAttribute("href", "#/");
    expect(document.body).not.toHaveTextContent(/kaboom|secret stack/);

    rerender(
      <RouteErrorBoundary resetKey="b">
        <p>Fine again</p>
      </RouteErrorBoundary>,
    );
    expect(screen.getByText("Fine again")).toBeInTheDocument();
  });

  it("explains a failed page download (a new version was deployed) the same friendly way", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function ChunkFail(): JSX.Element {
      throw new TypeError("Failed to fetch dynamically imported module: /assets/Project-abc.js");
    }
    render(
      <RouteErrorBoundary resetKey="a">
        <ChunkFail />
      </RouteErrorBoundary>,
    );
    expect(screen.getByText(/could not be loaded/i)).toBeInTheDocument();
  });
});

describe("connection banner", () => {
  it("appears once the server is unreachable, retries, and goes away when it answers", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ConnectionBanner />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    act(() => markOffline());
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent(/can.t reach the logobench server/i);

    await user.click(screen.getByRole("button", { name: /retry/i }));
    expect(fetchMock).toHaveBeenCalledWith("/api/config", expect.anything());
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(serverReachable()).toBe(false);

    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ demo: false }), { status: 200 }));
    await user.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(serverReachable()).toBe(true);
  });

  it("a failed API request flips the store; any answer from the server flips it back", async () => {
    const { api } = await import("../api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(api.listProjects()).rejects.toMatchObject({ code: "OFFLINE" });
    expect(serverReachable()).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "nope" }), { status: 404 })));
    await expect(api.getProject("x")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(serverReachable()).toBe(true);
  });
});

describe("App routes", () => {
  function stubApi() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const body = url === "/api/config" ? { demo: false } : url === "/api/settings" ? { provider: "gemini", hasGeminiKey: true } : [];
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
  }

  it("an unknown address shows a not-found page with a way back", async () => {
    stubApi();
    window.location.hash = "#/no/such/page";
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: /page not found/i }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to your logos/i })).toHaveAttribute("href", "#/");
    expect(document.title).toBe("Page not found – LogoBench");
  });

  it("pages are loaded on demand (code-split) and render after a loading placeholder", async () => {
    stubApi();
    window.location.hash = "#/forms";
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Forms" }, { timeout: 5000 })).toBeInTheDocument();
  });
});

describe("prefetch", () => {
  it("hands the started request to the first taker only", async () => {
    const { prefetch, takePrefetched } = await import("../api");
    const load = vi.fn(async () => 42);
    prefetch("k", load);
    prefetch("k", load);
    expect(load).toHaveBeenCalledTimes(1);
    await expect(takePrefetched<number>("k")).resolves.toBe(42);
    expect(takePrefetched("k")).toBeNull();
  });

  it("a failed prefetch is not an unhandled rejection and reaches the taker", async () => {
    const { prefetch, takePrefetched } = await import("../api");
    prefetch("bad", async () => {
      throw new Error("nope");
    });
    await expect(takePrefetched("bad")).rejects.toThrow("nope");
  });
});
