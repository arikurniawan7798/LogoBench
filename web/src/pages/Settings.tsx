import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, PROVIDERS, type ApiError, type Provider, type PublicSettings, type SettingsInput } from "../api";
import ErrorBanner from "../components/ErrorBanner";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  cn,
  IconAlert,
  IconCheck,
  IconChevronRight,
  Input,
  PageHeader,
  SelectMenu,
  Skeleton,
} from "../components/ui";
import { useApiError, useToast, useToastsEnabled } from "../components/toast";
import { DemoNote, useDemo, useDemoLock } from "../components/demo";

export const PROVIDER_NAMES: Record<Provider, string> = {
  gemini: "Gemini",
  ollama: "Ollama",
  "openai-compatible": "OpenAI-compatible",
  cloudflare: "Cloudflare Workers AI",
};

/** Base URL presets for the OpenAI-compatible provider: picking one only fills the field. Examples, not endorsements. */
export const OPENAI_PRESETS = [
  { id: "openrouter", name: "OpenRouter (free models)", url: "https://openrouter.ai/api/v1", model: "vendor/model:free" },
  { id: "mistral", name: "Mistral", url: "https://api.mistral.ai/v1", model: "a Mistral vision model id" },
  { id: "groq", name: "Groq", url: "https://api.groq.com/openai/v1", model: "a Groq vision model id" },
  { id: "local", name: "Local server (LM Studio, llama.cpp)", url: "http://127.0.0.1:1234/v1", model: "the model loaded locally" },
] as const;

/**
 * Cloudflare models offered in the Settings dropdown. Examples only: the app cannot know which models are free on the
 * user's plan (the server checks Cloudflare's catalog at request time and refuses models flagged as needing Workers
 * Paid). Figures were measured on the maintainer's free account: examples, not a promise.
 * `short` is the option text after the name; `note` is shown under the control for the selected model.
 */
export const CLOUDFLARE_GROUPS = [
  { id: "recommended", label: "Recommended" },
  { id: "other", label: "Other free image-capable models (examples)" },
  { id: "not", label: "Not recommended" },
] as const;
export const CLOUDFLARE_CANDIDATES = [
  {
    id: "@cf/mistralai/mistral-small-3.1-24b-instruct",
    name: "Mistral Small 3.1 24B",
    group: "recommended",
    short: "verified · ~60 neurons/review · ~160 reviews/day",
    note: "Recommended starting point (verified): 3 of 3 real reviews valid on the first try, about 55 to 75 neurons per review (mean 62, so roughly 160 reviews a day on the free allowance), measured on 2026-12-16 on the maintainer's free account.",
  },
  {
    id: "@cf/meta/llama-4-scout-17b-16e-instruct",
    name: "Llama 4 Scout 17B",
    group: "other",
    short: "tested with a tiny image only",
    note: "Verified with a tiny test image only (about 22 neurons for that tiny call); not yet measured on real reviews.",
  },
  {
    id: "@cf/meta/llama-3.2-11b-vision-instruct",
    name: "Llama 3.2 11B Vision",
    group: "other",
    short: "not yet tested",
    note: "Not yet tested.",
  },
  {
    id: "@cf/qwen/qwen3.8-27b",
    name: "Qwen 3.8 27B",
    group: "not",
    short: "reasoning model · ~283 neurons/review · ~35 reviews/day · can be cut off",
    note: "Reasoning model, expensive: not recommended. About 283 neurons per real review (roughly 35 reviews a day on the free allowance), and its reply can be cut off while it is still thinking.",
  },
] as const;

/**
 * OpenRouter free models with image input offered in the dropdown (checked on 2026-12-16 with a free-tier key and a tiny
 * test image). The router id "openrouter/free" is deliberately absent (unpredictable, and refused by the ":free" rule).
 * The server re-checks every model against OpenRouter's catalogue (all prices 0, image input) before the first request.
 */
export const OPENROUTER_GROUPS = [
  { id: "recommended", label: "Recommended" },
  { id: "other", label: "Other free image-capable models" },
] as const;
export const OPENROUTER_MODELS = [
  { id: "meta/muse-ember-1.1:free", name: "Meta Muse Ember 1.1", group: "recommended", short: "verified · fast · free" },
  { id: "nvidia/nemotron-3.5-super-vl:free", name: "NVIDIA Nemotron 3.5 Super VL", group: "other", short: "verified · slow (~25 s) · thinks a lot" },
  { id: "google/gemma-4-31b-it:free", name: "Google Gemma 4 31B", group: "other", short: "rate-limited upstream when tested (429), may work at other times" },
  { id: "google/gemma-4-26b-a4b-it:free", name: "Google Gemma 4 26B", group: "other", short: "rate-limited upstream when tested (429), may work at other times" },
  { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", name: "NVIDIA Nemotron 3 Nano Omni (reasoning)", group: "other", short: "not yet tested" },
] as const;
const isListedOpenRouterModel = (id: string) => OPENROUTER_MODELS.some((m) => m.id === id);

/** Select value for "Other model id…" (never a valid model id, so it can never be saved). */
export const OTHER_MODEL = "__other__";
const isListedModel = (id: string) => CLOUDFLARE_CANDIDATES.some((m) => m.id === id);

const isOpenRouter = (url: string) => {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === "openrouter.ai" || h.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
};
const LOCAL_URL_RE = /^http:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i;

/** Client-side mirror of the server's OpenRouter rule (the server enforces it too). */
export function openRouterProblem(url: string, model: string): string | null {
  return isOpenRouter(url) && model.trim() && !model.trim().endsWith(":free") ? "Only OpenRouter models ending in :free are allowed." : null;
}

function ready(id: Provider, s: PublicSettings, form: SettingsInput): boolean {
  if (id === "ollama") return true;
  if (id === "cloudflare") return s.hasCloudflareToken && s.hasCloudflareAccount;
  if (id === "openai-compatible") return s.hasOpenaiKey || LOCAL_URL_RE.test(form.openaiBaseUrl);
  return s.hasGeminiKey;
}

const toForm = (s: PublicSettings): SettingsInput => ({
  provider: s.provider,
  backupProvider: s.backupProvider ?? null,
  geminiModel: s.geminiModel,
  ollamaModel: s.ollamaModel,
  ollamaUrl: s.ollamaUrl,
  openaiBaseUrl: s.openaiBaseUrl ?? "",
  openaiModel: s.openaiModel ?? "",
  cloudflareModel: s.cloudflareModel ?? "",
  cloudflareTransport: s.cloudflareTransport ?? "openai",
});

export default function Settings() {
  const [saved, setSaved] = useState<PublicSettings | null>(null);
  const [form, setForm] = useState<SettingsInput | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const report = useApiError();
  const toast = useToast();
  const toastsOn = useToastsEnabled();
  const { demo, locked } = useDemo();
  const lock = useDemoLock();

  useEffect(() => {
    let live = true;
    api.getSettings().then(
      (s) => {
        if (!live) return;
        setSaved(s);
        setForm(toForm(s));
      },
      (e) => live && setError(report(e)),
    );
    return () => {
      live = false;
    };
  }, [report]);

  const set = <K extends keyof SettingsInput>(k: K, v: SettingsInput[K]) => {
    setNotice("");
    setForm((f) => {
      if (!f) return f;
      const next = { ...f, [k]: v };
      // The backup must differ from the primary.
      if (k === "provider" && next.backupProvider === v) next.backupProvider = null;
      return next;
    });
  };

  const orProblem = form ? openRouterProblem(form.openaiBaseUrl, form.openaiModel) : null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form || orProblem) return;
    setSaving(true);
    setError(null);
    setNotice("");
    try {
      const s = await api.saveSettings(form);
      setSaved(s);
      setForm(toForm(s));
      setNotice("Settings saved. They apply to the next AI request.");
      toast.success("Settings saved.", "They apply to the next AI request.");
    } catch (err) {
      setError(report(err));
    } finally {
      setSaving(false);
    }
  }

  const notes: Record<Provider, string> = {
    gemini: "hosted by Google, free tier available; the logo image is sent to Google",
    ollama: "runs a vision model locally; nothing leaves your machine as long as the Ollama URL points to this machine",
    "openai-compatible": "any OpenAI-style endpoint: OpenRouter, Mistral, Groq or a local server; the logo goes to that endpoint",
    cloudflare: "Cloudflare's hosted models with a daily free allowance; the logo image is sent to Cloudflare",
  };
  const uses = (id: Provider) => form?.provider === id || form?.backupProvider === id;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Settings"
        description={<p>Choose which model reads your logos. Changes apply to the next request, no restart needed.</p>}
      />

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      {demo && (
        <Callout tone="info" title="Settings are read-only in this demo">
          <p className="text-fg-muted">
            No AI provider is connected here, so nothing is sent to a model. Run LogoBench on your own machine with a Gemini key, a
            Cloudflare or other free provider, or a local Ollama model to review your own logos.
          </p>
        </Callout>
      )}

      {!form && !error && <Skeleton label="Loading settings…" lines={4} />}

      {form && saved && (
        <form onSubmit={onSubmit} className="flex flex-col gap-6">
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-6">
            <Card as="fieldset" className="min-w-0">
              <legend className="sr-only">AI provider</legend>
              <CardHeader level={2} title="AI provider" description="Which service reviews your logos and suggests colors and type." />
              <div className="grid gap-3 md:grid-cols-2">
                {PROVIDERS.map((id) => {
                  const checked = form.provider === id;
                  const ok = ready(id, saved, form);
                  return (
                    <label
                      key={id}
                      className={cn(
                        "relative flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-[border-color,background-color] duration-150",
                        "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ring",
                        checked ? "border-accent bg-accent-soft/60 ring-1 ring-accent" : "border-line hover:border-accent-line hover:bg-accent-soft/50",
                      )}
                    >
                      <input
                        type="radio"
                        name="provider"
                        value={id}
                        checked={checked}
                        onChange={() => set("provider", id)}
                        className="mt-1 size-4 shrink-0 cursor-pointer accent-[var(--lb-accent)] focus-visible:outline-none"
                      />
                      <span className="min-w-0 flex-1 text-sm leading-6">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <strong className="font-semibold text-fg">{PROVIDER_NAMES[id]}</strong>
                          {id !== "ollama" && (
                            <Badge tone={ok ? "success" : "warn"} className="px-1.5 py-0 text-[0.6875rem]">
                              {ok ? "ready" : "needs .env"}
                            </Badge>
                          )}
                        </span>
                        <span className="text-fg-muted">{notes[id]}</span>
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="mt-5 grid gap-4 border-t border-line pt-5 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] md:items-start">
                <SelectMenu
                  id="backup-provider"
                  label="Backup provider (optional)"
                  value={form.backupProvider ?? ""}
                  onChange={(v) => set("backupProvider", (v || null) as Provider | null)}
                  showDescription={false}
                  groups={[
                    { id: "none", options: [{ value: "", label: "None", description: "Only the main provider answers." }] },
                    {
                      id: "providers",
                      divider: true,
                      options: PROVIDERS.filter((id) => id !== form.provider).map((id) => ({
                        value: id,
                        label: PROVIDER_NAMES[id],
                        description: ready(id, saved, form) ? "configured" : id === "ollama" ? "local" : "needs its key in .env",
                      })),
                    },
                  ]}
                />
                <p className="text-[0.8125rem] leading-6 text-fg-muted md:pt-7">
                  Answers only when the main provider is rate limited, unreachable or out of its daily free allowance. Key, model and
                  answer problems are shown to you instead, never hidden behind the backup. Results say which provider answered.
                </p>
              </div>
            </Card>

            <Callout tone="warn" title="Free models only">
              <p className="text-fg-muted">
                LogoBench never needs a paid plan or a card. It cannot always tell whether a model or plan is free, though: use only models
                and plans you have confirmed are free. Paid usage is billed by the provider, not by LogoBench.
              </p>
            </Callout>

            <div className="grid items-start gap-6 lg:grid-cols-2">
              <Card as="fieldset" className={cn("min-w-0", uses("gemini") && "border-accent-line")}>
                <legend className="sr-only">Gemini</legend>
                <CardHeader level={2} title="Gemini" actions={<KeyBadge ok={saved.hasGeminiKey} yes="Key set" no="No key" />} />
                <div className="flex flex-col gap-4">
                  <Input
                    id="gemini-model"
                    label="Model name"
                    type="text"
                    required
                    className="font-mono"
                    value={form.geminiModel}
                    onChange={(e) => set("geminiModel", e.target.value)}
                    spellCheck={false}
                    hint={<>If reviews fail with &quot;model not found&quot;, check ai.google.dev for a current free-tier vision model.</>}
                  />
                  <KeyStatus ok={saved.hasGeminiKey} yes="API key configured on the server" no="No API key configured" />
                  <EnvNote>
                    The key never passes through this page. Put it in the <code>.env</code> file at the project root as{" "}
                    <code>GEMINI_API_KEY=…</code> (or set the <code>GEMINI_API_KEY</code> environment variable) and restart the server.
                  </EnvNote>
                  <PrivacyNote>
                    The Gemini free tier may use requests to improve Google&rsquo;s models; check Google&rsquo;s current terms.
                  </PrivacyNote>
                </div>
              </Card>

              <Card as="fieldset" className={cn("min-w-0", uses("ollama") && "border-accent-line")}>
                <legend className="sr-only">Ollama</legend>
                <CardHeader level={2} title="Ollama" description="A local model server on this machine." />
                <div className="flex flex-col gap-4">
                  <Input
                    id="ollama-model"
                    label="Model name"
                    type="text"
                    required
                    className="font-mono"
                    value={form.ollamaModel}
                    onChange={(e) => set("ollamaModel", e.target.value)}
                    spellCheck={false}
                  />
                  <Input
                    id="ollama-url"
                    label="Server URL"
                    type="url"
                    required
                    className="font-mono"
                    value={form.ollamaUrl}
                    onChange={(e) => set("ollamaUrl", e.target.value)}
                    spellCheck={false}
                  />
                  <PrivacyNote>Nothing leaves your machine: the best choice for confidential client logos.</PrivacyNote>
                </div>
              </Card>

              <OpenAiCard form={form} saved={saved} set={set} problem={orProblem} highlighted={uses("openai-compatible")} />
              <CloudflareCard form={form} saved={saved} set={set} highlighted={uses("cloudflare")} />
            </div>
          </fieldset>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" loading={saving} loadingText="Saving…" {...lock}>
              Save settings
            </Button>
            <DemoNote />
            {/* With toasts on, the success toast is the announcer; this stays as a visible note. */}
            <span role={toastsOn ? undefined : "status"} className="text-sm text-fg-muted">
              {notice}
            </span>
          </div>
        </form>
      )}
    </div>
  );
}

type CardProps = {
  form: SettingsInput;
  saved: PublicSettings;
  set: <K extends keyof SettingsInput>(k: K, v: SettingsInput[K]) => void;
  highlighted: boolean;
};

function OpenAiCard({ form, saved, set, problem, highlighted }: CardProps & { problem: string | null }) {
  const needed = form.provider === "openai-compatible" || form.backupProvider === "openai-compatible";
  const preset = OPENAI_PRESETS.find((p) => p.url === form.openaiBaseUrl);
  const local = LOCAL_URL_RE.test(form.openaiBaseUrl);
  const or = isOpenRouter(form.openaiBaseUrl);
  const orChosen = OPENROUTER_MODELS.find((m) => m.id === form.openaiModel);
  // "Other model id…" on OpenRouter: chosen explicitly, or any saved id that is not in the list (so a problem with it
  // is always visible next to the field).
  const [orOtherPicked, setOrOtherPicked] = useState(false);
  const orOther = or && (orOtherPicked || (form.openaiModel !== "" && !isListedOpenRouterModel(form.openaiModel)));
  return (
    <Card as="fieldset" className={cn("min-w-0", highlighted && "border-accent-line")}>
      <legend className="sr-only">OpenAI-compatible</legend>
      <CardHeader
        level={2}
        title="OpenAI-compatible"
        description="Any endpoint that speaks the OpenAI chat API."
        actions={<KeyBadge ok={saved.hasOpenaiKey} yes="Key set" no="No key" />}
      />
      <div className="flex flex-col gap-4">
        <SelectMenu
          id="openai-preset"
          label="Preset"
          value={preset?.id ?? ""}
          onChange={(v) => {
            const p = OPENAI_PRESETS.find((x) => x.id === v);
            if (!p) return;
            set("openaiBaseUrl", p.url);
            // Only free models on OpenRouter: drop a model id that could never be used there.
            if (p.id === "openrouter" && form.openaiModel && !form.openaiModel.trim().endsWith(":free")) set("openaiModel", "");
          }}
          showDescription={false}
          hint="Examples only: picking one fills in the base URL."
          groups={[
            { id: "custom", options: [{ value: "", label: "Custom URL", description: "Type the base URL below." }] },
            { id: "presets", divider: true, options: OPENAI_PRESETS.map((p) => ({ value: p.id, label: p.name, description: p.url })) },
          ]}
        />
        <Input
          id="openai-base-url"
          label="Base URL"
          type="url"
          required={needed}
          placeholder="https://…/v1"
          className="font-mono"
          value={form.openaiBaseUrl}
          onChange={(e) => set("openaiBaseUrl", e.target.value)}
          spellCheck={false}
          hint="https:// only (http:// is fine for localhost). Never put a key in the URL."
        />
        {or && (
          <SelectMenu
            id="openai-model-select"
            label="Model"
            required={needed}
            value={orOther ? OTHER_MODEL : (orChosen?.id ?? "")}
            placeholder="Choose a free model"
            describedBy="openai-model-note"
            onChange={(v) => {
              if (v === OTHER_MODEL) {
                setOrOtherPicked(true);
                return;
              }
              setOrOtherPicked(false);
              set("openaiModel", v);
            }}
            groups={[
              ...OPENROUTER_GROUPS.map((g) => ({
                id: g.id,
                label: g.label,
                options: OPENROUTER_MODELS.filter((m) => m.group === g.id).map((m) => ({ value: m.id, label: m.name, description: m.short })),
              })),
              {
                id: "other-id",
                divider: true,
                options: [{ value: OTHER_MODEL, label: "Other model id…", description: "Only ids ending in :free" }],
              },
            ]}
          />
        )}
        {(!or || orOther) && (
          <Input
            id="openai-model"
            label="Model id"
            type="text"
            required={needed}
            placeholder={or ? "vendor/model:free" : (preset?.model ?? "model id from the provider's catalogue")}
            className="font-mono"
            value={form.openaiModel}
            onChange={(e) => set("openaiModel", e.target.value)}
            spellCheck={false}
            error={problem ?? undefined}
            hint={
              or
                ? "OpenRouter: only free models, whose ids end in :free, are allowed. Make sure the chosen model supports image input."
                : "Make sure the chosen model supports image input."
            }
          />
        )}
        {or && (
          <div id="openai-model-note" className="rounded-lg border border-line p-3.5 text-[0.8125rem] leading-6 text-fg-muted">
            {orChosen && !orOther ? (
              <>
                <p className="break-all font-mono text-[0.75rem] text-fg">{orChosen.id}</p>
                <p className="mt-1">{orChosen.short}.</p>
              </>
            ) : (
              <p>{orOther ? "A model you chose yourself: LogoBench has not tested it." : "Pick a free model. Meta Muse Ember 1.1 is the recommended starting point."}</p>
            )}
            <p className="mt-2">
              Checked on 2026-12-16 with a free-tier key and a tiny test image; free models come and go, so this list is examples only.
              OpenRouter&rsquo;s free models are shared and limited: accounts without credits have low daily limits, and popular free
              models are often rate-limited upstream. Check OpenRouter&rsquo;s current limits.
            </p>
          </div>
        )}
        <KeyStatus
          ok={saved.hasOpenaiKey || local}
          yes={saved.hasOpenaiKey ? "API key configured on the server" : "Local server: no key needed"}
          no="No API key configured"
        />
        <EnvNote>
          Put the key in <code>.env</code> as <code>OPENAI_COMPAT_API_KEY=…</code> and restart the server. Switching to another
          provider means swapping both the key in <code>.env</code> and the base URL here.
        </EnvNote>
        {or ? (
          <Callout tone="info" title="Free models only">
            <p className="text-fg-muted">
              On OpenRouter LogoBench only uses model ids ending in <code>:free</code>, and before the first request it checks
              OpenRouter&rsquo;s public catalogue that every price for the model is 0 and that it accepts images; anything else is
              refused. LogoBench never adds credits or paid models.
            </p>
          </Callout>
        ) : (
          <Callout tone="warn">
            <p className="text-fg-muted">
              LogoBench cannot tell whether this model or plan is free. Use only models and plans you have confirmed are free; paid usage
              is billed by the provider, not by LogoBench.
            </p>
          </Callout>
        )}
        {or ? (
          <PrivacyNote>
            Free models may be served by third-party providers that log prompts and images and may use them to improve their models.
            Do not send confidential client logos through free tiers: use a paid tier with data controls, a provider with zero data
            retention, or Ollama. Check OpenRouter&rsquo;s and each provider&rsquo;s current terms.
          </PrivacyNote>
        ) : (
          <PrivacyNote>
            Free tiers of some providers (for example Mistral&rsquo;s Experiment plan) may use requests to improve their models; check
            each provider&rsquo;s current terms.
          </PrivacyNote>
        )}
      </div>
    </Card>
  );
}

function CloudflareCard({ form, saved, set, highlighted }: CardProps) {
  const needed = form.provider === "cloudflare" || form.backupProvider === "cloudflare";
  const both = saved.hasCloudflareToken && saved.hasCloudflareAccount;
  // A saved id that is not in the list opens in "Other model id…" mode, with the text field pre-filled.
  const [other, setOther] = useState(() => form.cloudflareModel !== "" && !isListedModel(form.cloudflareModel));
  const chosen = CLOUDFLARE_CANDIDATES.find((m) => m.id === form.cloudflareModel);
  const selectValue = other ? OTHER_MODEL : chosen ? chosen.id : "";
  return (
    <Card as="fieldset" className={cn("min-w-0", highlighted && "border-accent-line")}>
      <legend className="sr-only">Cloudflare Workers AI</legend>
      <CardHeader
        level={2}
        title="Cloudflare Workers AI"
        description="Hosted open models on Cloudflare's Workers Free plan."
        actions={
          <>
            <KeyBadge ok={saved.hasCloudflareAccount} yes="Account set" no="No account" />
            <KeyBadge ok={saved.hasCloudflareToken} yes="Token set" no="No token" />
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <SelectMenu
          id="cloudflare-model-select"
          label="Model"
          required={needed}
          value={selectValue}
          placeholder="Choose a model"
          describedBy="cloudflare-model-note"
          onChange={(v) => {
            if (v === OTHER_MODEL) {
              setOther(true);
              return; // keep the current value as the starting point of the text field
            }
            setOther(false);
            set("cloudflareModel", v);
          }}
          groups={[
            ...CLOUDFLARE_GROUPS.map((g) => ({
              id: g.id,
              label: g.label,
              options: CLOUDFLARE_CANDIDATES.filter((m) => m.group === g.id).map((m) => ({ value: m.id, label: m.name, description: m.short })),
            })),
            {
              id: "other-id",
              divider: true,
              options: [{ value: OTHER_MODEL, label: "Other model id…", description: "Paste any id from Cloudflare's catalogue" }],
            },
          ]}
        />
        {other && (
          <Input
            id="cloudflare-model"
            label="Model id"
            type="text"
            required={needed}
            placeholder="@cf/vendor/model-name"
            className="font-mono"
            value={form.cloudflareModel}
            onChange={(e) => set("cloudflareModel", e.target.value)}
            spellCheck={false}
            hint="Paste the exact id from Cloudflare's catalogue; make sure the chosen model supports image input."
          />
        )}
        <div id="cloudflare-model-note" className="rounded-lg border border-line p-3.5 text-[0.8125rem] leading-6 text-fg-muted">
          {chosen && !other ? (
            <>
              <p className="break-all font-mono text-[0.75rem] text-fg">{chosen.id}</p>
              <p className="mt-1">{chosen.note}</p>
            </>
          ) : (
            <p>
              {other
                ? "A model you chose yourself: LogoBench has not measured it."
                : "Pick a model. Mistral Small 3.1 is the recommended starting point."}
            </p>
          )}
          <p className="mt-2">
            {/* In "Other" mode the text field's hint carries this sentence. */}
            {!other && "Make sure the chosen model supports image input. "}
            The list holds examples: verify they are free for your account and plan before use, LogoBench cannot know which models
            are free on your plan. Figures are measurements on one account, not a promise: real logos cost more than tiny test images
            (about 2.5 to 7 times as much for 1 to 1.8 MB logos).
          </p>
          <p className="mt-2">
            Before the first request LogoBench looks the model up in your Cloudflare catalogue and refuses models marked as needing
            Workers Paid. Image-to-text models such as LLaVA or Moondream only caption images and are not suitable for design review.
          </p>
        </div>
        <KeyStatus ok={both} yes="Account id and API token configured on the server" no="Account id or API token missing" />
        <EnvNote>
          Put <code>CLOUDFLARE_ACCOUNT_ID=…</code> and <code>CLOUDFLARE_API_TOKEN=…</code> (a token with Workers AI permission) in{" "}
          <code>.env</code> and restart the server. Neither ever passes through this page.
        </EnvNote>
        <Callout tone="info" title="Daily free allowance">
          <p className="text-fg-muted">
            The Workers Free plan documents 10,000 neurons per day, resetting at 00:00 UTC; when they are used up Cloudflare answers with an
            error instead of billing. Keep the account on the Free plan: on Workers Paid, usage above the allowance can be billed. Check
            Cloudflare&rsquo;s current terms.
          </p>
        </Callout>
        <details className="group rounded-lg border border-line bg-subtle open:bg-surface">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3.5 py-2.5 text-sm font-medium text-fg hover:text-accent-text [&::-webkit-details-marker]:hidden">
            <IconChevronRight className="size-4 text-fg-subtle transition-transform group-open:rotate-90" />
            Advanced: transport
          </summary>
          <div className="border-t border-line px-3.5 py-3.5">
            <SelectMenu
              id="cloudflare-transport"
              label="Endpoint"
              value={form.cloudflareTransport}
              onChange={(v) => set("cloudflareTransport", v as SettingsInput["cloudflareTransport"])}
              hint="Both send the same request; switch only if one of them misbehaves for your model."
              groups={[
                {
                  id: "transports",
                  options: [
                    { value: "openai", label: "OpenAI-compatible", description: "/ai/v1/chat/completions" },
                    { value: "native", label: "Native Workers AI", description: "/ai/run/<model>" },
                  ],
                },
              ]}
            />
          </div>
        </details>
        <PrivacyNote>The logo image is sent to Cloudflare; check Cloudflare&rsquo;s current terms on how requests are handled.</PrivacyNote>
      </div>
    </Card>
  );
}

function KeyBadge({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return (
    <Badge tone={ok ? "success" : "warn"} icon={<span className={cn("size-1.5 rounded-full", ok ? "bg-success" : "bg-warn")} aria-hidden="true" />}>
      {ok ? yes : no}
    </Badge>
  );
}

function KeyStatus({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm font-medium",
        ok ? "border-success-line bg-success-soft text-success" : "border-warn-line bg-warn-soft text-warn",
      )}
      aria-live="polite"
    >
      {ok ? <IconCheck className="size-4 shrink-0" /> : <IconAlert className="size-4 shrink-0" />}
      <span>{ok ? yes : no}</span>
    </div>
  );
}

function EnvNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg bg-subtle p-3.5 text-[0.8125rem] leading-6 text-fg-muted">
      <p>{children}</p>
    </div>
  );
}

function PrivacyNote({ children }: { children: ReactNode }) {
  return (
    <p className="text-[0.8125rem] leading-6 text-fg-muted">
      <span className="font-medium text-fg">Privacy: </span>
      {children}
    </p>
  );
}
