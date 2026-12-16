import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import Settings, { CLOUDFLARE_CANDIDATES, OPENAI_PRESETS, OPENROUTER_MODELS, openRouterProblem } from "../pages/Settings";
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

type User = ReturnType<typeof userEvent.setup>;
/** Opens a SelectMenu and returns its listbox. */
async function openMenu(user: User, combo: HTMLElement) {
  if (combo.getAttribute("aria-expanded") !== "true") await user.click(combo);
  return screen.getByRole("listbox");
}
/** data-value of every option in the open listbox, in order. */
const valuesOf = (listbox: HTMLElement) => within(listbox).getAllByRole("option").map((o) => o.getAttribute("data-value"));
async function pick(user: User, combo: HTMLElement, value: string) {
  const listbox = await openMenu(user, combo);
  const option = within(listbox).getAllByRole("option").find((o) => o.getAttribute("data-value") === value);
  if (!option) throw new Error(`no option ${value}`);
  await user.click(option);
}

describe("Settings: providers", () => {
  it("offers four providers as radios and a backup select that excludes the primary", async () => {
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: settings }) });
    const user = userEvent.setup();
    render(<Settings />);
    const group = await screen.findByRole("group", { name: "AI provider" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["gemini", "ollama", "openai-compatible", "cloudflare"]);
    expect(within(group).getByRole("radio", { name: /gemini/i })).toBeChecked();

    const backup = screen.getByRole("combobox", { name: /backup provider \(optional\)/i });
    expect(backup).toHaveTextContent("None");
    expect(valuesOf(await openMenu(user, backup))).toEqual(["", "ollama", "openai-compatible", "cloudflare"]);
    await pick(user, backup, "cloudflare");
    expect(backup).toHaveTextContent("Cloudflare Workers AI");
    // choosing the backup's provider as primary clears the backup
    await user.click(within(group).getByRole("radio", { name: /cloudflare workers ai/i }));
    expect(backup).toHaveTextContent("None");
    expect(valuesOf(await openMenu(user, backup))).not.toContain("cloudflare");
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

  it("the OpenRouter (free models) preset fills the base URL and offers a free-model menu; Save sends the exact id", async () => {
    const put = vi.fn();
    mockFetch({
      "GET /api/settings": () => ({ status: 200, body: { ...settings, provider: "openai-compatible" } }),
      "PUT /api/settings": (init) => {
        const b = JSON.parse(String(init?.body));
        put(b);
        return { status: 200, body: { ...settings, ...b } };
      },
    });
    const user = userEvent.setup();
    render(<Settings />);
    const oa = await screen.findByRole("group", { name: "OpenAI-compatible" });
    const presets = valuesOf(await openMenu(user, within(oa).getByRole("combobox", { name: "Preset" })));
    expect(presets).toEqual(["", "openrouter", "mistral", "groq", "local"]);
    expect(screen.getByRole("option", { name: /^OpenRouter \(free models\)/ })).toBeInTheDocument();
    await pick(user, within(oa).getByRole("combobox", { name: "Preset" }), "openrouter");
    expect(within(oa).getByLabelText("Base URL")).toHaveValue(OPENAI_PRESETS[0].url);
    // a model menu instead of a free-text id
    expect(within(oa).queryByLabelText("Model id")).toBeNull();
    const combo = within(oa).getByRole("combobox", { name: "Model" });
    expect(combo).toHaveTextContent("Choose a free model");
    const listbox = await openMenu(user, combo);
    const groups = within(listbox)
      .getAllByRole("group")
      .map((g) => [g.getAttribute("aria-label"), within(g).getAllByRole("option").map((o) => [o.getAttribute("data-value"), o.textContent])]);
    expect(groups).toEqual([
      ["Recommended", [["meta/muse-ember-1.1:free", "Meta Muse Ember 1.1verified · fast · free"]]],
      [
        "Other free image-capable models",
        [
          ["nvidia/nemotron-3.5-super-vl:free", "NVIDIA Nemotron 3.5 Super VLverified · slow (~25 s) · thinks a lot"],
          ["google/gemma-4-31b-it:free", "Google Gemma 4 31Brate-limited upstream when tested (429), may work at other times"],
          ["google/gemma-4-26b-a4b-it:free", "Google Gemma 4 26Brate-limited upstream when tested (429), may work at other times"],
          ["nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", "NVIDIA Nemotron 3 Nano Omni (reasoning)not yet tested"],
        ],
      ],
      [null, [["__other__", "Other model id…Only ids ending in :free"]]],
    ]);
    // every listed id is a ':free' id; the unpredictable router id is not offered
    expect(OPENROUTER_MODELS.every((m) => m.id.endsWith(":free"))).toBe(true);
    expect(listbox.innerHTML).not.toContain("openrouter/free");
    await user.keyboard("{Escape}");
    // empty model blocks Save
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).not.toHaveBeenCalled();
    await pick(user, combo, "meta/muse-ember-1.1:free");
    expect(combo).toHaveTextContent("Meta Muse Ember 1.1");
    expect(within(oa).getByText("verified · fast · free.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).toHaveBeenCalledTimes(1);
    const sent = put.mock.calls[0][0];
    expect(sent).toMatchObject({ openaiBaseUrl: "https://openrouter.ai/api/v1", openaiModel: "meta/muse-ember-1.1:free" });
    expect(Object.keys(sent).some((k) => /key|token|account/i.test(k))).toBe(false);
  });

  it("OpenRouter 'Other model id…' only accepts ids ending in :free", async () => {
    const put = vi.fn();
    mockFetch({
      "GET /api/settings": () => ({ status: 200, body: { ...settings, provider: "openai-compatible", openaiBaseUrl: "https://openrouter.ai/api/v1" } }),
      "PUT /api/settings": (init) => {
        const b = JSON.parse(String(init?.body));
        put(b);
        return { status: 200, body: { ...settings, ...b } };
      },
    });
    const user = userEvent.setup();
    render(<Settings />);
    const oa = await screen.findByRole("group", { name: "OpenAI-compatible" });
    await pick(user, within(oa).getByRole("combobox", { name: "Model" }), "__other__");
    const model = within(oa).getByLabelText("Model id");
    await user.type(model, "openrouter/free");
    expect(model).toHaveAccessibleDescription(/only openrouter models ending in :free are allowed/i);
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).not.toHaveBeenCalled();
    await user.clear(model);
    await user.type(model, "vendor/vision:free");
    expect(model).not.toHaveAttribute("aria-invalid", "true");
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put.mock.calls[0][0].openaiModel).toBe("vendor/vision:free");
  });

  it("a saved non-free id on OpenRouter shows the field with its error; switching to the preset clears a non-free id", async () => {
    mockFetch({
      "GET /api/settings": () => ({ status: 200, body: { ...settings, openaiBaseUrl: "https://openrouter.ai/api/v1", openaiModel: "openai/gpt-5" } }),
    });
    const user = userEvent.setup();
    const { unmount } = render(<Settings />);
    let oa = await screen.findByRole("group", { name: "OpenAI-compatible" });
    expect(within(oa).getByRole("combobox", { name: "Model" })).toHaveTextContent("Other model id…");
    expect(within(oa).getByLabelText("Model id")).toHaveAccessibleDescription(/only openrouter models ending in :free/i);
    unmount();
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: { ...settings, openaiBaseUrl: "https://api.mistral.ai/v1", openaiModel: "mistral-small-latest" } }) });
    render(<Settings />);
    oa = await screen.findByRole("group", { name: "OpenAI-compatible" });
    expect(within(oa).getByLabelText("Model id")).toHaveValue("mistral-small-latest");
    await pick(user, within(oa).getByRole("combobox", { name: "Preset" }), "openrouter");
    expect(within(oa).queryByLabelText("Model id")).toBeNull();
    expect(within(oa).getByRole("combobox", { name: "Model" })).toHaveTextContent("Choose a free model");
  });

  it("OpenRouter copy: free-only statement, limits and privacy; other hosts keep the generic warning", async () => {
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: { ...settings, openaiBaseUrl: "https://openrouter.ai/api/v1" } }) });
    const { unmount } = render(<Settings />);
    const oa = await screen.findByRole("group", { name: "OpenAI-compatible" });
    expect(within(oa).getByText(/every price for the model is 0 and that it accepts images/)).toBeInTheDocument();
    expect(within(oa).getByText(/never adds credits or paid models/)).toBeInTheDocument();
    expect(within(oa).getByText(/low daily limits.*check openrouter.s current limits/i)).toBeInTheDocument();
    expect(within(oa).getByText(/third-party providers that log prompts and images.*do not send confidential client logos/i)).toBeInTheDocument();
    expect(within(oa).queryByText(/cannot tell whether this model or plan is free/)).toBeNull();
    unmount();
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: { ...settings, openaiBaseUrl: "https://api.groq.com/openai/v1" } }) });
    render(<Settings />);
    const other = await screen.findByRole("group", { name: "OpenAI-compatible" });
    expect(within(other).getByText(/cannot tell whether this model or plan is free/)).toBeInTheDocument();
    expect(within(other).queryByRole("combobox", { name: "Model" })).toBeNull();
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
    expect(within(cf).getByText(/the list holds examples: verify they are free for your account and plan before use/i)).toBeInTheDocument();
    expect(within(cf).getByText(/cannot know which models are free on your plan/i)).toBeInTheDocument();
    expect(screen.getAllByText(/^Privacy:/).length).toBe(4);
    expect(screen.getByText(/free tiers of some providers .* may use requests to improve their models/i)).toBeInTheDocument();
  });

  it("Cloudflare model dropdown: grouped examples with exact ids and notes; no paid-only, caption-only or non-chat model", async () => {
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
    const combo = within(cf).getByRole("combobox", { name: "Model" });
    // first time: the placeholder shows and the free-text field is hidden
    expect(combo).toHaveTextContent("Choose a model");
    expect(within(cf).queryByLabelText("Model id")).toBeNull();
    const listbox = await openMenu(user, combo);
    const groups = within(listbox)
      .getAllByRole("group")
      .map((g) => [
        g.getAttribute("aria-label"),
        within(g)
          .getAllByRole("option")
          .map((o) => [o.getAttribute("data-value"), o.textContent]),
      ]);
    expect(groups).toEqual([
      ["Recommended", [["@cf/mistralai/mistral-small-3.1-24b-instruct", "Mistral Small 3.1 24Bverified · ~60 neurons/review · ~160 reviews/day"]]],
      [
        "Other free image-capable models (examples)",
        [
          ["@cf/meta/llama-4-scout-17b-16e-instruct", "Llama 4 Scout 17Btested with a tiny image only"],
          ["@cf/meta/llama-3.2-11b-vision-instruct", "Llama 3.2 11B Visionnot yet tested"],
        ],
      ],
      ["Not recommended", [["@cf/qwen/qwen3.8-27b", "Qwen 3.8 27Breasoning model · ~283 neurons/review · ~35 reviews/day · can be cut off"]]],
      [null, [["__other__", "Other model id…Paste any id from Cloudflare's catalogue"]]],
    ]);
    expect(listbox.textContent).not.toMatch(/kimi|llava|moondream|clef/i);
    // the popup lives in a portal on <body>, not inside the card (so no card can clip it)
    expect(cf.contains(listbox)).toBe(false);
    await user.keyboard("{Escape}");
    expect(within(cf).getByText(/real logos cost more than tiny test images/i)).toBeInTheDocument();
    expect(within(cf).getByText(/cannot know which models are free on your plan/i)).toBeInTheDocument();
    // transport lives in a collapsed "Advanced" section
    expect(within(cf).getByText(/advanced: transport/i).closest("details")).not.toHaveAttribute("open");
    expect(within(cf).getByRole("combobox", { name: "Endpoint", hidden: true })).toHaveTextContent("OpenAI-compatible");
  });

  it("choosing a listed model shows its note; Save sends the exact id; an empty model blocks Save", async () => {
    const put = vi.fn();
    mockFetch({
      "GET /api/settings": () => ({ status: 200, body: { ...settings, provider: "cloudflare" } }),
      "PUT /api/settings": (init) => {
        const b = JSON.parse(String(init?.body));
        put(b);
        return { status: 200, body: { ...settings, ...b } };
      },
    });
    const user = userEvent.setup();
    render(<Settings />);
    const cf = await screen.findByRole("group", { name: "Cloudflare Workers AI" });
    const combo = within(cf).getByRole("combobox", { name: "Model" });
    expect(combo).toHaveAttribute("aria-required", "true");
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).not.toHaveBeenCalled();
    await pick(user, combo, "@cf/qwen/qwen3.8-27b");
    expect(combo).toHaveAccessibleDescription(/reasoning model, expensive: not recommended\..*283 neurons.*35 reviews a day.*cut off/i);
    await pick(user, combo, "@cf/mistralai/mistral-small-3.1-24b-instruct");
    expect(combo).toHaveTextContent("Mistral Small 3.1 24B");
    const note = within(cf).getByText(/^Recommended starting point \(verified\)/);
    expect(note).toHaveTextContent(/3 of 3 real reviews.*55 to 75 neurons.*160 reviews a day/);
    expect(within(cf).queryByLabelText("Model id")).toBeNull();
    await pick(user, combo, "@cf/meta/llama-3.2-11b-vision-instruct");
    expect(within(cf).getByText("Not yet tested.")).toBeInTheDocument();
    await pick(user, combo, "@cf/meta/llama-4-scout-17b-16e-instruct");
    expect(within(cf).getByText(/verified with a tiny test image only/i)).toBeInTheDocument();
    expect(combo).toHaveFocus();
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].cloudflareModel).toBe("@cf/meta/llama-4-scout-17b-16e-instruct");
  });

  it("'Other model id…' reveals the text field (pre-filled); choosing a listed model hides it again", async () => {
    const put = vi.fn();
    mockFetch({
      "GET /api/settings": () => ({ status: 200, body: { ...settings, provider: "cloudflare", cloudflareModel: "@cf/mistralai/mistral-small-3.1-24b-instruct" } }),
      "PUT /api/settings": (init) => {
        const b = JSON.parse(String(init?.body));
        put(b);
        return { status: 200, body: { ...settings, ...b } };
      },
    });
    const user = userEvent.setup();
    render(<Settings />);
    const cf = await screen.findByRole("group", { name: "Cloudflare Workers AI" });
    const combo = within(cf).getByRole("combobox", { name: "Model" });
    expect(combo).toHaveTextContent("Mistral Small 3.1 24B");
    const listbox = await openMenu(user, combo);
    expect(within(listbox).getAllByRole("option", { selected: true }).map((o) => o.getAttribute("data-value"))).toEqual([
      "@cf/mistralai/mistral-small-3.1-24b-instruct",
    ]);
    await pick(user, combo, "__other__");
    expect(combo).toHaveTextContent("Other model id…");
    const field = within(cf).getByLabelText("Model id");
    expect(field).toHaveValue("@cf/mistralai/mistral-small-3.1-24b-instruct");
    expect(field).toHaveClass("font-mono");
    expect(field).toHaveAccessibleDescription("Paste the exact id from Cloudflare's catalogue; make sure the chosen model supports image input.");
    await user.clear(field);
    await user.type(field, "@cf/vendor/my-vision-model");
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put.mock.calls[0][0].cloudflareModel).toBe("@cf/vendor/my-vision-model");
    // still "Other" after the save round-trip
    expect(await within(cf).findByLabelText("Model id")).toHaveValue("@cf/vendor/my-vision-model");
    expect(combo).toHaveTextContent("Other model id…");
    await pick(user, combo, "@cf/qwen/qwen3.8-27b");
    expect(within(cf).queryByLabelText("Model id")).toBeNull();
  });

  it("a saved id that is not in the list opens as 'Other' with the field pre-filled; an empty Other field blocks Save", async () => {
    const put = vi.fn();
    mockFetch({
      "GET /api/settings": () => ({ status: 200, body: { ...settings, provider: "cloudflare", cloudflareModel: "@cf/someone/custom-vision" } }),
      "PUT /api/settings": () => {
        put();
        return { status: 200, body: settings };
      },
    });
    const user = userEvent.setup();
    render(<Settings />);
    const cf = await screen.findByRole("group", { name: "Cloudflare Workers AI" });
    expect(within(cf).getByRole("combobox", { name: "Model" })).toHaveTextContent("Other model id…");
    const field = within(cf).getByLabelText("Model id");
    expect(field).toHaveValue("@cf/someone/custom-vision");
    expect(within(cf).getByText(/a model you chose yourself/i)).toBeInTheDocument();
    await user.clear(field);
    expect(field).toBeRequired();
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    expect(put).not.toHaveBeenCalled();
  });

  it("is disabled with an explanation in the demo", async () => {
    mockFetch({ "GET /api/settings": () => ({ status: 200, body: { ...settings, demo: true } }) });
    const demo: DemoState = { demo: true, repoUrl: "https://example.com" };
    render((<DemoProvider value={demo}>{<Settings />}</DemoProvider>) as ReactNode);
    await screen.findByText(/settings are read-only in this demo/i);
    for (const r of screen.getAllByRole("radio")) expect(r).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /backup provider/i })).toBeDisabled();
    expect(within(screen.getByRole("group", { name: "Cloudflare Workers AI" })).getByRole("combobox", { name: "Model" })).toBeDisabled();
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
    rerender(<AnsweredBy provider="openai-compatible (openrouter.ai)" model="meta/muse-ember-1.1:free via Meta" />);
    expect(screen.getByTestId("answered-by")).toHaveTextContent(
      "Answered by openai-compatible (openrouter.ai) · model meta/muse-ember-1.1:free via Meta",
    );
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
