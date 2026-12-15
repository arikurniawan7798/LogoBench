import { describe, it, expect } from "vitest";
import os from "node:os";
import path from "node:path";
import { assertBindAllowed, ConfigError, DEFAULT_REPO_URL, isLoopbackHost, loadConfig } from "../src/config.js";

// loadConfig takes the environment as an argument, so these tests never touch process.env.
const env = (vars: Record<string, string>) => vars as NodeJS.ProcessEnv;

describe("loadConfig defaults (no demo variables)", () => {
  it("keeps the local-only behavior: loopback host, no demo, no extra hosts, no proxy trust", () => {
    const c = loadConfig(env({}));
    expect(c.demo).toBe(false);
    expect(c.host).toBe("127.0.0.1");
    expect(c.port).toBe(3001);
    expect(c.allowedHosts).toEqual([]);
    expect(c.trustProxy).toBe(false);
    expect(path.basename(c.dataDir)).toBe("data");
  });

  it("reads the OpenAI-compatible key and Cloudflare credentials outside demo mode (trimmed)", () => {
    const c = loadConfig(env({ OPENAI_COMPAT_API_KEY: " a ", CLOUDFLARE_ACCOUNT_ID: "b", CLOUDFLARE_API_TOKEN: "c" }));
    expect([c.openaiKey, c.cloudflareAccountId, c.cloudflareToken]).toEqual(["a", "b", "c"]);
    expect(loadConfig(env({ CLOUDFLARE_API_TOKEN: "  " })).cloudflareToken).toBeUndefined();
  });
  it("reads GEMINI_API_KEY outside demo mode", () => {
    expect(loadConfig(env({ GEMINI_API_KEY: "k" })).geminiKey).toBe("k");
  });

  it("ignores ALLOWED_HOSTS outside demo mode", () => {
    expect(loadConfig(env({ ALLOWED_HOSTS: "demo.example.com" })).allowedHosts).toEqual([]);
  });
});

describe("loadConfig in demo mode", () => {
  it("DEMO_MODE=1 or true turns it on; other values do not", () => {
    for (const v of ["1", "true", "TRUE", " true "]) expect(loadConfig(env({ DEMO_MODE: v })).demo, v).toBe(true);
    for (const v of ["0", "false", "", "yes", "on"]) expect(loadConfig(env({ DEMO_MODE: v })).demo, v).toBe(false);
  });

  it("never reads the OpenAI-compatible key or the Cloudflare credentials", () => {
    const c = loadConfig(env({ DEMO_MODE: "1", OPENAI_COMPAT_API_KEY: "a", CLOUDFLARE_ACCOUNT_ID: "b", CLOUDFLARE_API_TOKEN: "c" }));
    expect([c.openaiKey, c.cloudflareAccountId, c.cloudflareToken]).toEqual([undefined, undefined, undefined]);
  });
  it("never exposes a Gemini key", () => {
    expect(loadConfig(env({ DEMO_MODE: "1", GEMINI_API_KEY: "secret" })).geminiKey).toBeUndefined();
  });

  it("defaults DATA_DIR to an ephemeral folder under the OS temp dir, but honours DATA_DIR", () => {
    expect(loadConfig(env({ DEMO_MODE: "1" })).dataDir).toBe(path.join(os.tmpdir(), "logobench-demo"));
    const custom = path.join(os.tmpdir(), "elsewhere");
    expect(loadConfig(env({ DEMO_MODE: "1", DATA_DIR: custom })).dataDir).toBe(custom);
  });

  it("parses ALLOWED_HOSTS: trimmed, lower-cased, exact names and a single leading wildcard", () => {
    const c = loadConfig(env({ DEMO_MODE: "1", ALLOWED_HOSTS: " Demo.Example.com, *.onrender.com ,," }));
    expect(c.allowedHosts).toEqual(["demo.example.com", "*.onrender.com"]);
  });

  it("adds the host name a platform announces (Render, Hugging Face), deduplicated, in demo mode only", () => {
    const c = loadConfig(env({ DEMO_MODE: "1", ALLOWED_HOSTS: "logobench.onrender.com", RENDER_EXTERNAL_HOSTNAME: "LogoBench.onrender.com" }));
    expect(c.allowedHosts).toEqual(["logobench.onrender.com"]);
    expect(loadConfig(env({ DEMO_MODE: "1", SPACE_HOST: "me-logobench.hf.space" })).allowedHosts).toEqual(["me-logobench.hf.space"]);
    expect(loadConfig(env({ RENDER_EXTERNAL_HOSTNAME: "logobench.onrender.com" })).allowedHosts).toEqual([]);
    // A custom domain may follow, comma-separated; malformed entries are skipped rather than stopping the demo.
    expect(loadConfig(env({ DEMO_MODE: "1", SPACE_HOST: "me-x.hf.space, demo.example.com" })).allowedHosts).toEqual(["me-x.hf.space", "demo.example.com"]);
    expect(loadConfig(env({ DEMO_MODE: "1", SPACE_HOST: "*.hf.space,bad host,x.hf.space." })).allowedHosts).toEqual([]);
  });

  it("refuses malformed ALLOWED_HOSTS entries", () => {
    for (const bad of ["*", "*.com", "a.*.com", "**.x.com", "demo.example.com.", "user@demo.example.com", "demo.example.com:443", "http://demo.example.com", "exa mple.com", "-bad.com", "*example.com"]) {
      expect(() => loadConfig(env({ DEMO_MODE: "1", ALLOWED_HOSTS: bad })), bad).toThrow(ConfigError);
    }
  });

  it("TRUST_PROXY is a hop count; 0 or unset means off; junk is refused", () => {
    expect(loadConfig(env({ TRUST_PROXY: "1" })).trustProxy).toBe(1);
    expect(loadConfig(env({ TRUST_PROXY: "0" })).trustProxy).toBe(false);
    for (const bad of ["true", "-1", "1.5", "abc", "100"]) expect(() => loadConfig(env({ TRUST_PROXY: bad })), bad).toThrow(ConfigError);
  });

  it("DEMO_REPO_URL defaults to the GitHub repository and only accepts https URLs", () => {
    expect(loadConfig(env({ DEMO_MODE: "1" })).repoUrl).toBe(DEFAULT_REPO_URL);
    expect(loadConfig(env({ DEMO_MODE: "1", DEMO_REPO_URL: "https://example.com/fork" })).repoUrl).toBe("https://example.com/fork");
    for (const bad of ["javascript:alert(1)", "http://example.com", "not a url"]) {
      expect(() => loadConfig(env({ DEMO_MODE: "1", DEMO_REPO_URL: bad })), bad).toThrow(ConfigError);
    }
  });
});

describe("startup errors", () => {
  it("never echo the offending value (it may come from .env)", () => {
    const secretish = "s3cr3t-value";
    for (const vars of <Record<string, string>[]>[
      { DEMO_MODE: "1", ALLOWED_HOSTS: `${secretish} x` },
      { TRUST_PROXY: secretish },
      { DEMO_MODE: "1", DEMO_REPO_URL: `http://${secretish}` },
    ]) {
      let message = "";
      try {
        loadConfig(env(vars));
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, JSON.stringify(vars)).not.toBe("");
      expect(message).not.toContain(secretish);
    }
    let bind = "";
    try {
      assertBindAllowed(loadConfig(env({ HOST: "10.9.8.7" })));
    } catch (e) {
      bind = (e as Error).message;
    }
    expect(bind).toMatch(/^Binding to a non-loopback address is only allowed in DEMO_MODE: LogoBench has no login/);
    expect(bind).not.toContain("10.9.8.7");
  });
});

describe("binding", () => {
  it("recognizes loopback addresses", () => {
    for (const h of ["127.0.0.1", "127.1.2.3", "::1", "localhost"]) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ["0.0.0.0", "::", "192.168.1.10", "example.com"]) expect(isLoopbackHost(h), h).toBe(false);
  });

  it("refuses a non-loopback HOST unless DEMO_MODE is on", () => {
    expect(() => assertBindAllowed(loadConfig(env({ HOST: "0.0.0.0" })))).toThrow(
      "Binding to a non-loopback address is only allowed in DEMO_MODE: LogoBench has no login",
    );
    expect(() => assertBindAllowed(loadConfig(env({ HOST: "0.0.0.0", DEMO_MODE: "1" })))).not.toThrow();
    expect(() => assertBindAllowed(loadConfig(env({})))).not.toThrow();
  });
});
