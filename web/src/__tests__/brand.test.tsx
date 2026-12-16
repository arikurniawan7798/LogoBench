import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { AppShell } from "../components/AppShell";
import { DemoProvider } from "../components/demo";
import { ShortcutsProvider } from "../components/Shortcuts";
import { markOnline } from "../connection";
import type { Route } from "../router";

// Vitest runs with the web workspace as its root (vite.config.ts lives there).
const WEB = process.cwd();
const REPO = join(WEB, "..");
const PUBLIC = join(WEB, "public");

function shell(route: Route = { page: "home" }) {
  return render(
    <DemoProvider value={{ demo: false }}>
      <ShortcutsProvider route={route}>
        <AppShell route={route}>
          <h1>Page</h1>
        </AppShell>
      </ShortcutsProvider>
    </DemoProvider>,
  );
}

beforeEach(() => {
  window.location.hash = "";
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  markOnline();
});

describe("brand logo in the app shell", () => {
  it("names the sidebar home link 'LogoBench' exactly once, as text, with decorative images", () => {
    shell();
    const sidebar = document.getElementById("app-sidebar")!;
    const home = within(sidebar).getByRole("link", { name: "LogoBench" });
    // The name comes from one text node only: no alt text repeats it.
    expect(screen.getAllByText("LogoBench")).toHaveLength(1);
    expect(within(home).getByText("LogoBench")).toHaveClass("sr-only");
    const imgs = Array.from(home.querySelectorAll("img"));
    expect(imgs.map((i) => i.dataset.brand)).toEqual(["wordmark-light", "wordmark-dark", "symbol"]);
    for (const img of imgs) expect(img).toHaveAttribute("alt", "");
    // The mobile top bar has its own symbol-only link with its own name.
    expect(screen.getByRole("link", { name: "LogoBench home" }).querySelector('img[data-brand="symbol"]')).not.toBeNull();
  });

  it("shows one colourway per theme and the symbol alone in the icon rail", () => {
    shell();
    const home = within(document.getElementById("app-sidebar")!).getByRole("link", { name: "LogoBench" });
    const light = home.querySelector('img[data-brand="wordmark-light"]')!;
    const dark = home.querySelector('img[data-brand="wordmark-dark"]')!;
    const symbol = home.querySelector('img[data-brand="symbol"]')!;
    expect(light).toHaveClass("block", "dark:hidden");
    expect(dark).toHaveClass("hidden", "dark:block");
    expect(light.parentElement).toHaveClass("md:max-lg:hidden");
    expect(symbol).toHaveClass("hidden", "md:max-lg:block");
    expect(light.getAttribute("src")).toMatch(/wordmark-light-300/);
    expect(dark.getAttribute("src")).toMatch(/wordmark-dark-300/);
    expect(light.getAttribute("srcset")).toMatch(/wordmark-light-600.* 600w/);
    expect(dark.getAttribute("srcset")).toMatch(/wordmark-dark-600.* 600w/);
  });

  it("gives every brand image explicit dimensions and async decoding (no layout shift)", () => {
    shell();
    const imgs = Array.from(document.querySelectorAll<HTMLImageElement>("img[data-brand]"));
    expect(imgs.length).toBe(4);
    for (const img of imgs) {
      expect(Number(img.getAttribute("width"))).toBeGreaterThan(0);
      expect(Number(img.getAttribute("height"))).toBeGreaterThan(0);
      expect(img).toHaveAttribute("decoding", "async");
      expect(img.getAttribute("srcset")).toBeTruthy();
      expect(img.getAttribute("sizes")).toMatch(/^\d+px$/);
    }
    // The wordmark keeps the artwork's aspect ratio (3436 x 897).
    const wm = imgs.find((i) => i.dataset.brand === "wordmark-light")!;
    expect(Number(wm.getAttribute("width")) / Number(wm.getAttribute("height"))).toBeCloseTo(3436 / 897, 1);
  });
});

/* ---------- static files referenced by index.html and the manifest ---------- */

const html = readFileSync(join(WEB, "index.html"), "utf8");
const manifest = JSON.parse(readFileSync(join(PUBLIC, "manifest.webmanifest"), "utf8")) as {
  icons: { src: string; sizes: string; purpose?: string }[];
  theme_color: string;
  background_color: string;
};

/** Root-relative URLs from href/src/content attributes that point into web/public (not the Vite entry or node_modules). */
function publicRefs(): string[] {
  const refs = [...html.matchAll(/\s(?:href|src|content)="(\/[^"/][^"]*)"/g)].map((m) => m[1]);
  return refs.filter((r) => !r.startsWith("/src/"));
}

function pngSize(file: string): [number, number] {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe("web/public icons and links", () => {
  it("every file index.html links to exists in web/public", () => {
    const refs = publicRefs();
    expect(refs).toEqual(expect.arrayContaining(["/favicon.ico", "/favicon-32.png", "/favicon-16.png", "/apple-touch-icon.png", "/manifest.webmanifest", "/og-image.jpg"]));
    for (const r of refs) expect(existsSync(join(PUBLIC, r)), `${r} is missing from web/public`).toBe(true);
  });

  it("every manifest icon exists with the size it declares", () => {
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) {
      const file = join(PUBLIC, icon.src);
      expect(existsSync(file), `${icon.src} is missing`).toBe(true);
      expect(pngSize(file).join("x")).toBe(icon.sizes);
    }
  });

  it("favicons and the touch icon have their nominal sizes", () => {
    expect(pngSize(join(PUBLIC, "favicon-16.png"))).toEqual([16, 16]);
    expect(pngSize(join(PUBLIC, "favicon-32.png"))).toEqual([32, 32]);
    expect(pngSize(join(PUBLIC, "apple-touch-icon.png"))).toEqual([180, 180]);
    const ico = readFileSync(join(PUBLIC, "favicon.ico"));
    expect([ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([1, 3]); // an icon file with 16, 32 and 48 px images
  });
});

/* ---------- accent tokens follow the logo violet ---------- */

describe("brand violet accent tokens", () => {
  const css = readFileSync(join(WEB, "src/index.css"), "utf8");
  const light = css.slice(css.indexOf(":root {"), css.indexOf("@variant dark"));
  const dark = css.slice(css.indexOf("@variant dark"));
  const token = (block: string, name: string) => block.match(new RegExp(`--lb-${name}:\\s*([^;]+);`))?.[1].trim();

  it("uses the violet accent set in both themes (AA-checked values)", () => {
    expect(token(light, "accent")).toBe("#6d28d9");
    expect(token(light, "accent-hover")).toBe("#5b21b6");
    expect(token(light, "accent-text")).toBe("#5b21b6");
    expect(token(light, "accent-soft")).toBe("#f5f3ff");
    expect(token(light, "ring")).toBe("#8b5cf6");
    expect(token(dark, "accent")).toBe("#7c3aed");
    expect(token(dark, "accent-hover")).toBe("#8450f2");
    expect(token(dark, "accent-text")).toBe("#c4b5fd");
    expect(token(dark, "ring")).toBe("#a78bfa");
  });

  it("leaves no old indigo accent behind", () => {
    expect(css).not.toMatch(/#4f46e5|#5b54ea|#6366f1|#818cf8|99 102 241/i);
  });
});

/* ---------- size budgets ---------- */

const KB = 1024;
const size = (f: string) => statSync(f).size;
const filesIn = (dir: string) => readdirSync(dir).map((f) => join(dir, f));

describe("brand asset size budgets", () => {
  it("keeps the in-app logo images small", () => {
    const files = filesIn(join(WEB, "src/assets/brand"));
    for (const f of files) expect(size(f), f).toBeLessThanOrEqual(40 * KB);
    expect(files.reduce((n, f) => n + size(f), 0)).toBeLessThanOrEqual(120 * KB);
  });

  it("keeps the README logo copies, icons and the social image within budget", () => {
    const docs = filesIn(join(REPO, "docs/brand"));
    for (const f of docs) expect(size(f), f).toBeLessThanOrEqual(120 * KB);
    const icons = ["favicon.ico", "favicon-16.png", "favicon-32.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"].map((f) => join(PUBLIC, f));
    for (const f of icons) expect(size(f), f).toBeLessThanOrEqual(80 * KB);
    expect(size(join(PUBLIC, "og-image.jpg"))).toBeLessThanOrEqual(150 * KB);
    const all = [...filesIn(join(WEB, "src/assets/brand")), ...docs, ...icons, join(PUBLIC, "og-image.jpg")];
    expect(all.reduce((n, f) => n + size(f), 0)).toBeLessThanOrEqual(600 * KB);
  });
});
