import { z } from "zod";
import type { Store } from "./storage.js";
import { PROVIDER_IDS, type ProviderSettings } from "./ai/provider.js";
import { CLOUDFLARE_TRANSPORTS, DEFAULT_CLOUDFLARE_TRANSPORT, isCloudflareModelId } from "./ai/cloudflare.js";
import { freeModelProblem, validateBaseUrl } from "./ai/baseurl.js";
import { DEFAULT_GEMINI_MODEL, DEFAULT_OLLAMA_MODEL, loadConfig } from "./config.js";

export type Settings = ProviderSettings;

const FILE = "settings.json";
// 127.0.0.1 rather than localhost: Node may resolve localhost to ::1 while Ollama listens on IPv4.
const DEFAULT_URL = "http://127.0.0.1:11434";
const MAX_MODEL = 200;

export class SettingsValidationError extends Error {}

const httpUrl = z.string().refine((v) => {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}, "ollamaUrl must be a valid http(s) URL");

/** "" (not configured) or a validated base URL, trailing slashes trimmed. Messages never echo the value. */
const baseUrlField = z
  .string()
  .max(500, "openaiBaseUrl is too long")
  .transform((v, ctx) => {
    if (!v.trim()) return "";
    const r = validateBaseUrl(v);
    if (!r.ok) {
      ctx.addIssue({ code: "custom", message: r.error });
      return z.NEVER;
    }
    return r.url;
  });

const modelField = (name: string) =>
  z.string().trim().max(MAX_MODEL, `${name} is too long`).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), `${name} contains control characters`);

const cloudflareModelField = modelField("cloudflareModel").refine(
  (v) => v === "" || isCloudflareModelId(v),
  "cloudflareModel must be a Cloudflare model id such as @cf/vendor/model-name",
);

const providerEnum = z.enum(PROVIDER_IDS);

/** Secret-looking fields for the new providers: refused outright (they live in .env only). */
const SECRET_FIELDS = ["openaiKey", "openaiApiKey", "apiKey", "cloudflareToken", "cloudflareApiToken", "cloudflareAccountId", "token"];

export const settingsInput = z
  .object({
    provider: providerEnum,
    backupProvider: providerEnum.nullable().optional(),
    geminiModel: z.string().trim().min(1, "geminiModel must not be empty"),
    ollamaModel: z.string().trim().min(1, "ollamaModel must not be empty"),
    ollamaUrl: httpUrl,
    openaiBaseUrl: baseUrlField.optional(),
    openaiModel: modelField("openaiModel").optional(),
    cloudflareModel: cloudflareModelField.optional(),
    cloudflareTransport: z.enum(CLOUDFLARE_TRANSPORTS).optional(),
    // Back-compat: the Gemini key may still be saved through the API (the web app never sends it).
    geminiKey: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.backupProvider && v.backupProvider === v.provider) {
      ctx.addIssue({ code: "custom", path: ["backupProvider"], message: "the backup provider must differ from the primary provider" });
    }
    const problem = freeModelProblem(v.openaiBaseUrl ?? "", v.openaiModel ?? "");
    if (problem) ctx.addIssue({ code: "custom", path: ["openaiModel"], message: problem });
  });

type Saved = Partial<Omit<Settings, "openaiKey" | "cloudflareAccountId" | "cloudflareToken">>;

const shape = {
  provider: providerEnum,
  backupProvider: providerEnum.nullable(),
  geminiModel: settingsInput.shape.geminiModel,
  ollamaModel: settingsInput.shape.ollamaModel,
  ollamaUrl: httpUrl,
  openaiBaseUrl: baseUrlField,
  openaiModel: modelField("openaiModel"),
  cloudflareModel: cloudflareModelField,
  cloudflareTransport: z.enum(CLOUDFLARE_TRANSPORTS),
};

/** Reads settings.json tolerantly: corrupt JSON or invalid fields fall back to defaults (never logs values). */
async function readSaved(store: Store): Promise<Saved> {
  let raw: unknown;
  try {
    raw = await store.readJson<unknown>(FILE);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    console.warn(`${FILE} is corrupt (not valid JSON); using default settings. Saving settings will overwrite it.`);
    return {};
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, schema] of Object.entries(shape)) {
    const r = (schema as z.ZodType).safeParse(o[k]);
    if (r.success) out[k] = r.data;
  }
  if (typeof o.geminiKey === "string" && o.geminiKey) out.geminiKey = o.geminiKey;
  const s = out as Saved;
  if (s.backupProvider && s.backupProvider === (s.provider ?? "gemini")) s.backupProvider = null;
  // A hand-edited file cannot sneak a paid OpenRouter model past the API's validation.
  if (s.openaiModel && freeModelProblem(s.openaiBaseUrl ?? "", s.openaiModel)) delete s.openaiModel;
  return s;
}

/** Effective settings: saved file (with defaults); the saved Gemini key beats the env key; other secrets come from env only. */
export async function loadSettings(store: Store): Promise<Settings> {
  const saved = await readSaved(store);
  const config = loadConfig();
  return {
    provider: saved.provider ?? "gemini",
    backupProvider: saved.backupProvider ?? null,
    geminiModel: saved.geminiModel ?? DEFAULT_GEMINI_MODEL,
    ollamaModel: saved.ollamaModel ?? DEFAULT_OLLAMA_MODEL,
    ollamaUrl: saved.ollamaUrl ?? DEFAULT_URL,
    openaiBaseUrl: saved.openaiBaseUrl ?? "",
    openaiModel: saved.openaiModel ?? "",
    // No default model: which models are free changes over time, so the user picks one.
    cloudflareModel: saved.cloudflareModel ?? "",
    cloudflareTransport: saved.cloudflareTransport ?? DEFAULT_CLOUDFLARE_TRANSPORT,
    geminiKey: saved.geminiKey || config.geminiKey || undefined,
    openaiKey: config.openaiKey,
    cloudflareAccountId: config.cloudflareAccountId,
    cloudflareToken: config.cloudflareToken,
  };
}

export async function saveSettings(store: Store, input: unknown): Promise<void> {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const sent = SECRET_FIELDS.filter((k) => k in (input as Record<string, unknown>));
    if (sent.length) {
      throw new SettingsValidationError(
        `${sent.join(", ")}: API keys, tokens and account ids for these providers are read from the server's .env file only, never through Settings.`,
      );
    }
  }
  const parsed = settingsInput.safeParse(input);
  if (!parsed.success) {
    throw new SettingsValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const saved = await readSaved(store);
  const { geminiKey, ...rest } = parsed.data;
  const key = geminiKey === undefined ? saved.geminiKey : geminiKey || undefined;
  // Fields an older client does not send keep their saved value.
  const merged = {
    backupProvider: saved.backupProvider ?? null,
    openaiBaseUrl: saved.openaiBaseUrl ?? "",
    openaiModel: saved.openaiModel ?? "",
    cloudflareModel: saved.cloudflareModel ?? "",
    cloudflareTransport: saved.cloudflareTransport ?? DEFAULT_CLOUDFLARE_TRANSPORT,
    ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
  } as Saved;
  if (merged.backupProvider === merged.provider) merged.backupProvider = null;
  const problem = freeModelProblem(merged.openaiBaseUrl ?? "", merged.openaiModel ?? "");
  if (problem) throw new SettingsValidationError(`openaiModel: ${problem}`);
  await store.writeJson(FILE, { ...merged, ...(key ? { geminiKey: key } : {}) });
}

/** What the browser sees: never a key, token or account id, only whether each is configured. */
export function publicSettings(s: Settings) {
  const { geminiKey, openaiKey, cloudflareAccountId, cloudflareToken, ...rest } = s;
  return {
    ...rest,
    hasGeminiKey: Boolean(geminiKey),
    hasOpenaiKey: Boolean(openaiKey),
    hasCloudflareToken: Boolean(cloudflareToken),
    hasCloudflareAccount: Boolean(cloudflareAccountId),
  };
}
