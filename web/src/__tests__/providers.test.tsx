import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import Settings, { CLOUDFLARE_CANDIDATES, OPENAI_PRESETS, openRouterProblem } from "../pages/Settings";
import ReviewTab from "../pages/ReviewTab";
import ErrorBanner from "../components/ErrorBanner";
import AnsweredBy from "../components/AnsweredBy";
import { quotaResetNote, titleFor } from "../components/errorCopy";
import { DemoProvider, type DemoState } from "../components/demo";
import { api, toApiError } from "../api";

type Handler = (init: RequestInit | undefined) => { status: number; body: unknown };

function mockFetch(routes: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    const key = `${(init?.method ?? "GET").toUpperCase()} ${url}`;
    const handler = routes[key];
    if (!handler) throw new Error(`Unexpected fetch: ${key}`);
    const { status, body } = handler(init);
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const settings = {
  provider: "gemini",
  backupProvider: null,
  geminiModel: "gemini-x",
  ollamaModel: "llava",
  ollamaUrl: "http://127.0.0.1:11434",
  openaiBaseUrl: "",
  openaiModel: "",
  cloudflareModel: "",
  cloudflareTransport: "openai",
  hasGeminiKey: true,
  hasOpenaiKey: false,
  hasCloudflareToken: true,
  hasCloudflareAccount: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Settings: providers", () => {
  it("offers four providers as radios and a backup select that excludes the primary", async () => {
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: settings }) });
    const user = userEvent.setup();
    render(<Settings />);
    const group = await screen.findByRole("group", { name: "AI provider" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["gemini", "ollama", "openai-compatible", "cloudflare"]);
    expect(within(group).getByRole("radio", { name: /gemini/i })).toBeChecked();

    const backup = screen.getByLabelText(/backup provider \(optional\)/i) as HTMLSelectElement;
    expect([...backup.options].map((o) => o.value)).toEqual(["", "ollama", "openai-compatible", "cloudflare"]);
    await user.selectOptions(backup, "cloudflare");
    expect(backup.value).toBe("cloudflare");
    // choosing the backup's provider as primary clears the backup
    await user.click(within(group).getByRole("radio", { name: /cloudflare workers ai/i }));
    expect(backup.value).toBe("");
    expect([...backup.options].map((o) => o.value)).not.toContain("cloudflare");
  });

  it("never has an input for a key, token or account id; shows set / not set badges instead", async () => {
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: settings }) });
    const { container } = render(<Settings />);
    await screen.findByRole("group", { name: "AI provider" });
    expect(container.querySelector('input[type="password"]')).toBeNull();
    for (const el of container.querySelectorAll("input, textarea")) {
      const label = (el as HTMLInputElement).labels?.[0]?.textContent ?? "";
      expect(`${label} ${el.id} ${el.getAttribute("name") ?? ""}`).not.toMatch(/key|token|secret|account/i);
    }
    const cf = screen.getByRole("group", { name: "Cloudflare Workers AI" });
    expect(within(cf).getByText("Token set")).toBeInTheDocument();
    expect(within(cf).getByText("No account")).toBeInTheDocument();
    expect(within(cf).getByText(/CLOUDFLARE_ACCOUNT_ID=…/)).toBeInTheDocument();
    const oa = screen.getByRole("group", { name: "OpenAI-compatible" });
    expect(within(oa).getByText("No key")).toBeInTheDocument();
    expect(within(oa).getByText(/OPENAI_COMPAT_API_KEY=…/)).toBeInTheDocument();
  });

  it("a preset fills the base URL; OpenRouter models must end in :free", async () => {
    const put = vi.fn();
    mockFetch({
      "GET /api/settings": () => ({ status: 200, body: settings }),
      "PUT /api/settings": (init) => {
        put(JSON.parse(String(init?.body)));
        return { status: 200, body: { ...settings, ...JSON.parse(String(init?.body)) } };
      },
    });
    const user = userEvent.setup();
    render(<Settings />);
    const oa = await screen.findByRole("group", { name: "OpenAI-compatible" });
    await user.selectOptions(within(oa).getByLabelText("Preset"), "openrouter");
    expect(within(oa).getByLabelText("Base URL")).toHaveValue(OPENAI_PRESETS[0].url);
    const model = within(oa).getByLabelText("Model id");
    await user.type(model, "meta-llama/llama-4-scout");
    expect(model).toHaveAccessibleDescription(/only openrouter models ending in :free are allowed/i);
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).not.toHaveBeenCalled();
    await user.type(model, ":free");
    expect(model).not.toHaveAttribute("aria-invalid", "true");
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).toHaveBeenCalledTimes(1);
    const sent = put.mock.calls[0][0];
    expect(sent).toMatchObject({ openaiBaseUrl: "https://openrouter.ai/api/v1", openaiModel: "meta-llama/llama-4-scout:free" });
    expect(Object.keys(sent).some((k) => /key|token|account/i.test(k))).toBe(false);
  });

  it("shows the free-only and model-input warnings, the Cloudflare allowance note and privacy notes", async () => {
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: settings }) });
    render(<Settings />);
    await screen.findByRole("group", { name: "AI provider" });
    expect(
      screen.getByText(/LogoBench cannot tell whether this model or plan is free\. Use only models and plans you have confirmed are free; paid usage is billed by the provider, not by LogoBench\./),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/make sure the chosen model supports image input/i).length).toBeGreaterThanOrEqual(2);
    const cf = screen.getByRole("group", { name: "Cloudflare Workers AI" });
    expect(within(cf).getByText(/10,000 neurons per day, resetting at 00:00 UTC/)).toBeInTheDocument();
    expect(within(cf).getByText(/Keep the account on the Free plan/)).toBeInTheDocument();
    expect(within(cf).getAllByText(/check cloudflare.s current terms/i).length).toBeGreaterThanOrEqual(1);
    expect(within(cf).getByText(/examples, verify they are free for your account and plan/i)).toBeInTheDocument();
    expect(within(cf).getByText(/cannot know which models are free on your plan/i)).toBeInTheDocument();
    expect(screen.getAllByText(/^Privacy:/).length).toBe(4);
    expect(screen.getByText(/free tiers of some providers .* may use requests to improve their models/i)).toBeInTheDocument();
  });

  it("Cloudflare candidates are examples that fill the model field; no paid-only or caption-only model is suggested", async () => {
    const ids = CLOUDFLARE_CANDIDATES.map((c) => c.id);
    expect(ids).toEqual([
      "@cf/mistralai/mistral-small-3.1-24b-instruct",
      "@cf/meta/llama-4-scout-17b-16e-instruct",
      "@cf/meta/llama-3.2-11b-vision-instruct",
      "@cf/qwen/qwen3.8-27b",
    ]);
    expect(ids.join(" ")).not.toMatch(/kimi|llava|moondream|clef/i);
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: settings }) });
    const user = userEvent.setup();
    render(<Settings />);
    const cf = await screen.findByRole("group", { name: "Cloudflare Workers AI" });
    const field = within(cf).getByLabelText("Model id");
    expect(field).toHaveValue("");
    const noteOf = (id: RegExp) => within(cf).getByText(id, { selector: "button" }).nextElementSibling;
    expect(noteOf(/mistral-small-3\.1/)).toHaveTextContent(/^Recommended starting point \(verified\)/);
    expect(noteOf(/mistral-small-3\.1/)).toHaveTextContent(/3 of 3 real reviews.*55 to 75 neurons.*160 reviews a day/);
    expect(noteOf(/llama-4-scout/)).toHaveTextContent(/verified with a tiny test image only/i);
    expect(noteOf(/llama-3\.2-11b-vision/)).toHaveTextContent("Not yet tested.");
    expect(noteOf(/qwen3\.8-27b/)).toHaveTextContent(/^Reasoning model, expensive: not recommended\..*283 neurons.*35 reviews a day.*cut off/);
    expect(within(cf).getAllByText(/recommended starting point/i)).toHaveLength(1);
    expect(within(cf).getByText(/real logos cost more than tiny test images/i)).toBeInTheDocument();
    expect(within(cf).queryByText(/clef/i)).toBeNull();
    await user.click(within(cf).getByRole("button", { name: `Use ${CLOUDFLARE_CANDIDATES[0].id}` }));
    expect(field).toHaveValue(CLOUDFLARE_CANDIDATES[0].id);
    // transport lives in a collapsed "Advanced" section
    expect(within(cf).getByText(/advanced: transport/i).closest("details")).not.toHaveAttribute("open");
    expect(within(cf).getByLabelText("Endpoint")).toHaveValue("openai");
  });

  it("is disabled with an explanation in the demo", async () => {
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: { ...settings, demo: true } }) });
    const demo: DemoState = { demo: true, repoUrl: "https://example.com" };
    render((<DemoProvider value={demo}>{<Settings />}</DemoProvider>) as ReactNode);
    await screen.findByText(/settings are read-only in this demo/i);
    for (const r of screen.getAllByRole("radio")) expect(r).toBeDisabled();
    expect(screen.getByLabelText(/backup provider/i)).toBeDisabled();
    expect(screen.getByRole("group", { name: "Cloudflare Workers AI" }).querySelector("input")).toBeDisabled();
  });

  it("openRouterProblem", () => {
    expect(openRouterProblem("https://openrouter.ai/api/v1", "x/y")).toMatch(/:free/);
    expect(openRouterProblem("https://openrouter.ai/api/v1", "x/y:free")).toBeNull();
    expect(openRouterProblem("https://openrouter.ai/api/v1", "")).toBeNull();
    expect(openRouterProblem("https://api.mistral.ai/v1", "x")).toBeNull();
  });
});

describe("QUOTA_EXHAUSTED", () => {
  const err = {
    code: "QUOTA_EXHAUSTED",
    message: "Cloudflare Workers AI: the daily free allowance is used up. It resets at 00:00 UTC (in about 2 h).",
    resetsAt: "2026-12-16T00:00:00.000Z",
  };

  it("title, local reset time and a link to set up a backup provider", () => {
    render(<ErrorBanner error={err} onDismiss={() => {}} />);
    expect(screen.getByText("Daily free limit reached")).toBeInTheDocument();
    expect(screen.getByText(err.message)).toBeInTheDocument();
    const local = new Date(err.resetsAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
    expect(screen.getByText(`The free allowance resets at ${local} (your local time).`)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /set up a backup provider in settings/i })).toHaveAttribute("href", "#/settings");
  });

  it("when the server's message already suggests a backup, the link just opens Settings", () => {
    render(<ErrorBanner error={{ ...err, message: `${err.message} To keep working, choose a backup provider in Settings.` }} onDismiss={() => {}} />);
    expect(screen.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", "#/settings");
    expect(screen.queryByRole("link", { name: /set up a backup provider/i })).toBeNull();
  });

  it("no reset note without a valid resetsAt", () => {
    expect(quotaResetNote({ code: "QUOTA_EXHAUSTED", message: "m" })).toBeNull();
    expect(quotaResetNote({ code: "QUOTA_EXHAUSTED", message: "m", resetsAt: "garbage" })).toBeNull();
    expect(quotaResetNote({ code: "RATE_LIMIT", message: "m", resetsAt: err.resetsAt })).toBeNull();
    expect(titleFor("QUOTA_EXHAUSTED")).toBe("Daily free limit reached");
  });

  it("the API client keeps resetsAt from the server's error body", async () => {
    mockFetch({ "POST /api/projects/p1/review": () => ({ status: 429, body: { error: err } }) });
    const e = await api.runReview("p1").catch((x) => x);
    expect(toApiError(e)).toMatchObject({ code: "QUOTA_EXHAUSTED", resetsAt: err.resetsAt, status: 429 });
  });
});

const review = {
  scores: Object.fromEntries(
    ["readability", "originality", "balance", "scalability", "misinterpretation"].map((d) => [d, { score: 7, reason: `${d}.` }]),
  ),
  personality: { presence: "Quiet", attitude: "Friendly", formality: "Formal", style: "Geometric", tone: "Warm", positioning: "Premium" },
  summary: "Tidy.",
};

describe("AnsweredBy", () => {
  it("renders provider and model as plain text, nothing without a provider", () => {
    const { container, rerender } = render(<AnsweredBy provider="cloudflare" model="@cf/meta/llama-3.1-8b-fast-v2" />);
    expect(screen.getByTestId("answered-by")).toHaveTextContent("Answered by cloudflare · model @cf/meta/llama-3.1-8b-fast-v2");
    rerender(<AnsweredBy provider={undefined} model="x" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<AnsweredBy provider="<b>x</b>" />);
    expect(screen.getByTestId("answered-by").innerHTML).not.toContain("<b>");
  });

  it("is shown on a cached review and on a fresh one", async () => {
    mockFetch({
      "GET /api/projects/p1/review": () => ({ status: 200, body: { result: review, cached: true, createdAt: "2026-12-01T10:00:00.000Z", provider: "gemini", model: "gemini-x" } }),
      "POST /api/projects/p1/review": () => ({ status: 200, body: { result: review, cached: false, provider: "cloudflare", model: "@cf/a/b" } }),
    });
    const user = userEvent.setup();
    render(<ReviewTab projectId="p1" />);
    expect(await screen.findByTestId("answered-by")).toHaveTextContent("Answered by gemini");
    await user.click(screen.getByRole("button", { name: /re-run/i }));
    expect(await screen.findByText("@cf/a/b")).toBeInTheDocument();
  });

  it("the empty Review state names every provider kind and points to Settings", async () => {
    mockFetch({ "GET /api/projects/p1/review": () => ({ status: 404, body: { error: "none" } }) });
    render(<ReviewTab projectId="p1" />);
    const note = await screen.findByText(/needs an ai provider set up in/i);
    expect(note).toHaveTextContent(
      "Needs an AI provider set up in Settings: Gemini, Cloudflare Workers AI or another free OpenAI-compatible provider (with its key in the server’s .env), or a local Ollama model.",
    );
    expect(within(note).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "#/settings");
  });

  it("old cached reviews without attribution show no badge", async () => {
    mockFetch({ "GET /api/projects/p1/review": () => ({ status: 200, body: { result: review, cached: true } }) });
    render(<ReviewTab projectId="p1" />);
    await screen.findByText("Tidy.");
    expect(screen.queryByTestId("answered-by")).toBeNull();
  });
});
