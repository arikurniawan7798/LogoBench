import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { request } from "./helpers/request.js";
import { createApp } from "../src/app.js";
import { matchPublicHost } from "../src/hostcheck.js";

// DNS-rebinding / cross-site protection: requests must name this server as Host, and state-changing
// requests carrying an Origin must come from this server's own origin (or the configured dev origin).
const PORT = 3001;
const GOOD = `127.0.0.1:${PORT}`;
const settingsBody = { provider: "ollama", geminiModel: "g", ollamaModel: "o", ollamaUrl: "http://127.0.0.1:11434" };

let dir: string;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-host-"));
  app = createApp({ dataDir: dir, hostCheck: { port: PORT, extraOrigins: ["http://localhost:5173"] } });
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Host / Origin guard", () => {
  it("a good Host (127.0.0.1, localhost, [::1] on the server port) gets 200", async () => {
    for (const host of [GOOD, `localhost:${PORT}`, `[::1]:${PORT}`, `LOCALHOST:${PORT}`]) {
      const res = await request(app).get("/api/health").set("Host", host);
      expect(res.status, host).toBe(200);
      expect(res.body).toEqual({ ok: true });
    }
  });

  it("a bad Host gets 403 with the JSON error shape", async () => {
    for (const host of ["example.com", `127.0.0.1:${PORT + 1}`, "127.0.0.1", `localhost.evil.com:${PORT}`]) {
      const res = await request(app).get("/api/health").set("Host", host);
      expect(res.status, host).toBe(403);
      expect(typeof res.body.error).toBe("string");
    }
  });

  it("a rebinding-style Host evil.com:<port> cannot read or change data", async () => {
    const list = await request(app).get("/api/projects").set("Host", `evil.com:${PORT}`);
    expect(list.status).toBe(403);
    const put = await request(app).put("/api/settings").set("Host", `evil.com:${PORT}`).send(settingsBody);
    expect(put.status).toBe(403);
    expect(fs.existsSync(path.join(dir, "settings.json"))).toBe(false);
  });

  it("a cross-origin POST/PUT is rejected with 403 even with a good Host", async () => {
    const put = await request(app).put("/api/settings").set("Host", GOOD).set("Origin", "https://attacker.example").send(settingsBody);
    expect(put.status).toBe(403);
    expect(typeof put.body.error).toBe("string");
    const nullOrigin = await request(app).post("/api/projects").set("Host", GOOD).set("Origin", "null").field("name", "x");
    expect(nullOrigin.status).toBe(403);
    const settings = await request(app).get("/api/settings").set("Host", GOOD);
    expect(settings.body.provider).toBe("gemini");
  });

  it("a same-origin PUT is accepted (server origin and the configured dev origin)", async () => {
    const same = await request(app).put("/api/settings").set("Host", GOOD).set("Origin", `http://${GOOD}`).send(settingsBody);
    expect(same.status).toBe(200);
    const dev = await request(app).put("/api/settings").set("Host", GOOD).set("Origin", "http://localhost:5173").send(settingsBody);
    expect(dev.status).toBe(200);
  });

  it("a non-browser POST/PUT with no Origin is accepted", async () => {
    const res = await request(app).put("/api/settings").set("Host", GOOD).send(settingsBody);
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe("ollama");
  });

  it("a cross-origin GET is allowed through (CORS keeps the response unreadable)", async () => {
    const res = await request(app).get("/api/health").set("Host", GOOD).set("Origin", "https://attacker.example");
    expect(res.status).toBe(200);
  });

  it("hostCheck: false disables the guard (tests over the IPC helper)", async () => {
    const open = createApp({ dataDir: dir, hostCheck: false });
    const res = await request(open).get("/api/health").set("Host", "evil.com");
    expect(res.status).toBe(200);
  });

  it("the default (no hostCheck option) is strict", async () => {
    const strict = createApp({ dataDir: dir });
    const res = await request(strict).get("/api/health");
    expect(res.status).toBe(403);
  });

  it("keeps rejecting look-alike loopback hosts (trailing dot, userinfo, other ports)", async () => {
    for (const host of [`127.0.0.1.:${PORT}`, `localhost.:${PORT}`, `user@127.0.0.1:${PORT}`, `127.0.0.1:${PORT}@evil.com`, `127.0.0.1:0${PORT}`, " "]) {
      const res = await request(app).get("/api/projects").set("Host", host);
      expect(res.status, host).toBe(403);
    }
  });

  it("publicHosts are ignored unless given (the default config never passes them)", async () => {
    const res = await request(app).get("/api/projects").set("Host", "demo.example.com");
    expect(res.status).toBe(403);
  });
});

/** Sends raw HTTP/1.1 bytes over a local IPC socket (supertest cannot send a header twice). */
async function rawRequest(handler: http.RequestListener, raw: string): Promise<string> {
  const where = process.platform === "win32" ? `//./pipe/logobench-raw-${process.pid}-${Date.now()}` : path.join(os.tmpdir(), `logobench-raw-${process.pid}-${Date.now()}.sock`);
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(where, resolve));
  try {
    return await new Promise<string>((resolve, reject) => {
      let out = "";
      const c = net.connect(where, () => c.write(raw));
      c.on("data", (d) => (out += d));
      c.on("end", () => resolve(out));
      c.on("error", reject);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (process.platform !== "win32") fs.rmSync(where, { force: true });
  }
}

describe("duplicate Host headers", () => {
  const CRLF = String.fromCharCode(13, 10);
  const statusLine = (res: string) => res.split(CRLF)[0];
  it("are refused even when the first one is good (a proxy may have used the other)", async () => {
    for (const hosts of [[GOOD, "evil.com"], [GOOD, GOOD]]) {
      const raw = ["GET /api/projects HTTP/1.1", ...hosts.map((h) => `Host: ${h}`), "Connection: close", "", ""].join(CRLF);
      expect(statusLine(await rawRequest(app, raw)), hosts.join(" + ")).toBe("HTTP/1.1 403 Forbidden");
    }
    const single = ["GET /api/projects HTTP/1.1", `Host: ${GOOD}`, "Connection: close", "", ""].join(CRLF);
    expect(statusLine(await rawRequest(app, single))).toBe("HTTP/1.1 200 OK");
  });
});

describe("matchPublicHost", () => {
  const patterns = ["demo.example.com", "*.onrender.com"];
  it("accepts exact names case-insensitively, with no port or the proxy's 80/443", () => {
    for (const h of ["demo.example.com", "DEMO.Example.COM", "demo.example.com:443", "demo.example.com:80"]) {
      expect(matchPublicHost(h, patterns), h).toBe(true);
    }
  });
  it("matches a leading wildcard on a label boundary, one label deep", () => {
    expect(matchPublicHost("logobench.onrender.com", patterns)).toBe(true);
    expect(matchPublicHost("LogoBench-x1.OnRender.com:443", patterns)).toBe(true);
    for (const h of ["evilonrender.com", "onrender.com", ".onrender.com", "a.b.onrender.com", "onrender.com.evil.com", "x.onrender.com.evil.com"]) {
      expect(matchPublicHost(h, patterns), h).toBe(false);
    }
  });
  it("rejects other ports, trailing dots, userinfo, junk and empty values", () => {
    for (const h of [
      "demo.example.com:8080",
      "demo.example.com:",
      "demo.example.com.",
      "demo.example.com.:443",
      "user@demo.example.com",
      "demo.example.com@evil.com",
      "demo.example.com evil.com",
      "demo.example.com,evil.com",
      "evil.com/demo.example.com",
      "xdemo.example.com",
      "demo.example.com.evil.com",
      "",
    ]) {
      expect(matchPublicHost(h, patterns), h).toBe(false);
    }
  });
  it("matches nothing with no patterns", () => {
    expect(matchPublicHost("demo.example.com", [])).toBe(false);
  });
});

describe("Host / Origin guard with public hosts (demo deployments)", () => {
  let pub: ReturnType<typeof createApp>;
  beforeEach(() => {
    pub = createApp({ dataDir: dir, hostCheck: { port: 8080, publicHosts: ["demo.example.com", "*.onrender.com"] } });
  });

  it("serves allowed public hosts and still serves loopback on the port", async () => {
    for (const host of ["demo.example.com", "demo.example.com:443", "logobench.onrender.com", "127.0.0.1:8080", "localhost:8080"]) {
      const res = await request(pub).get("/api/projects").set("Host", host);
      expect(res.status, host).toBe(200);
    }
  });

  it("refuses other hosts", async () => {
    for (const host of ["evil.com", "evilonrender.com", "demo.example.com.", "demo.example.com:8080", "a.b.onrender.com", "127.0.0.1:3001"]) {
      const res = await request(pub).get("/api/projects").set("Host", host);
      expect(res.status, host).toBe(403);
      expect(typeof res.body.error).toBe("string");
    }
  });

  it("accepts a same-origin write from the public host (http or https) and refuses foreign or null origins", async () => {
    const ok = await request(pub).put("/api/settings").set("Host", "demo.example.com").set("Origin", "https://demo.example.com").send(settingsBody);
    expect(ok.status).toBe(200);
    const okHttp = await request(pub).put("/api/settings").set("Host", "x.onrender.com").set("Origin", "http://x.onrender.com").send(settingsBody);
    expect(okHttp.status).toBe(200);
    for (const origin of [
      "https://evil.com",
      "null",
      "https://y.onrender.com", // allowed pattern, but not the host this request was sent to
      "https://demo.example.com:8443",
      "https://user@demo.example.com",
      "https://demo.example.com/",
      "ftp://demo.example.com",
      "https://demo.example.com.",
    ]) {
      const res = await request(pub).put("/api/settings").set("Host", "demo.example.com").set("Origin", origin).send(settingsBody);
      expect(res.status, origin).toBe(403);
    }
  });
});
