import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeSvg, SvgLimitError, SVG_LIMITS_DEMO, SVG_LIMITS_LOCAL, activeSvgLimits, setSvgLimits } from "../src/svg.js";
import { prepareImage, UnsupportedMediaError } from "../src/projects.js";
import { makeFavicons } from "../src/export/favicon.js";
import { rasterizeToPng } from "../src/image/raster.js";

const fixture = (name: string) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name));
const svg = (body: string, attrs = 'viewBox="0 0 10 10"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`;

afterEach(() => setSvgLimits(SVG_LIMITS_LOCAL));

/**
 * Realistic logo files that must be accepted locally (shapes from the security re-review; generated here instead of
 * committing large fixtures).
 */
const REALISTIC: Record<string, () => string> = {
  // An icon-set sheet: 10 symbols placed 60 times.
  sprite60: () => {
    let defs = "";
    for (let i = 0; i < 10; i++) defs += `<symbol id="s${i}" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></symbol>`;
    let body = "";
    for (let i = 0; i < 60; i++) body += `<use href="#s${i % 10}" x="${i * 3}" width="3" height="3"/>`;
    return svg(`<defs>${defs}</defs>${body}`, 'viewBox="0 0 200 20"');
  },
  // A radial ornament: one 400-path petal used 51 times (20,400 shapes expanded).
  radial51: () => {
    let body = "";
    for (let i = 0; i < 51; i++) body += `<use href="#petal" transform="rotate(${i * 7} 100 100)"/>`;
    return svg(`<defs><g id="petal">${'<path d="M0 0q5 10 0 20z"/>'.repeat(400)}</g></defs>${body}`, 'viewBox="0 0 200 200"');
  },
  // A detailed emblem (1,000 paths) repeated 24 times.
  emblem24: () => {
    let body = "";
    for (let i = 0; i < 24; i++) body += `<use href="#em" x="${i * 8}"/>`;
    return svg(`<defs><g id="em">${'<path d="M0 0l1 1z"/>'.repeat(1000)}</g></defs>${body}`, 'viewBox="0 0 200 200"');
  },
  // Illustrator "Save As": DOCTYPE with an entity, ~2,400 paths, 40 gradients, masks, 20 uses (~200 KB).
  illustrator: () => {
    let defs = "";
    for (let i = 0; i < 40; i++) {
      const c = (i * 99999).toString(16).padStart(6, "0").slice(0, 6);
      defs += `<linearGradient id="lg${i}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#${c}"/><stop offset=".5" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>`;
    }
    for (let i = 0; i < 3; i++) defs += `<mask id="mk${i}"><g>${'<path d="M0 0h50v50z" fill="#fff"/>'.repeat(10)}</g></mask>`;
    defs += `<g id="sym">${'<path d="M1 1c2 3 4 5 6 7s8 9 10 11z"/>'.repeat(30)}</g>`;
    let body = "";
    for (let g = 0; g < 50; g++) {
      body += `<g mask="url(#mk${g % 3})">`;
      for (let i = 0; i < 48; i++) body += `<path d="M${i} ${g}c1.2 3.4 5.6 7.8 9 10s3 4 5 6z" fill="url(#lg${(g + i) % 40})" opacity=".9"/>`;
      body += "</g>";
    }
    for (let i = 0; i < 20; i++) body += `<use xlink:href="#sym" transform="translate(${i * 5} 0)"/>`;
    return (
      '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [<!ENTITY ns_svg "http://www.w3.org/2000/svg">]>\n' +
      svg(`<defs>${defs}</defs>${body}`, 'version="1.1" viewBox="0 0 200 200"').replace('xmlns="http://www.w3.org/2000/svg"', 'xmlns="&ns_svg;"')
    );
  },
  // A Figma export: ~3,000 elements, a clip path and a drop-shadow filter on every tenth shape.
  figma: () => {
    const defs = '<filter id="sh" x="-10%" y="-10%" width="120%" height="120%"><feDropShadow dx="0" dy="1" stdDeviation="1"/></filter><clipPath id="cp"><rect width="200" height="200"/></clipPath>';
    let body = '<g clip-path="url(#cp)">';
    for (let i = 0; i < 2990; i++) {
      const c = (i * 4321).toString(16).padStart(6, "0").slice(0, 6);
      body += `<rect x="${i % 100}" y="${Math.floor(i / 100)}" width="1" height="1" fill="#${c}"${i % 10 === 0 ? ' filter="url(#sh)"' : ""}/>`;
    }
    return svg(`<defs>${defs}</defs>${body}</g>`, 'width="200" height="200" viewBox="0 0 200 200" fill="none"');
  },
};

describe("SVG complexity limits: local (default) profile", () => {
  it("is the default, generous profile", () => {
    expect(activeSvgLimits()).toBe(SVG_LIMITS_LOCAL);
    expect(SVG_LIMITS_LOCAL).toMatchObject({ maxUse: 1000, maxElements: 50_000, maxExpanded: 500_000 });
  });

  it("accepts realistic logo files and they still render", async () => {
    for (const [name, make] of Object.entries(REALISTIC)) {
      const { mime, bytes } = prepareImage(Buffer.from(make(), "utf8"));
      expect(mime, name).toBe("image/svg+xml");
      const png = await rasterizeToPng(bytes, mime, { maxSize: 64 });
      expect(png.subarray(1, 4).toString("latin1"), name).toBe("PNG");
    }
  }, 30_000);

  it("still refuses the 1.7 KB nested <use> fan-out fixture quickly, before any rendering", async () => {
    const started = Date.now();
    expect(() => sanitizeSvg(fixture("hostile-use-fanout.svg").toString("utf8"))).toThrow(SvgLimitError);
    let err: unknown;
    try {
      const { mime, bytes } = prepareImage(fixture("hostile-use-fanout.svg"));
      await makeFavicons(bytes, mime);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UnsupportedMediaError);
    expect((err as Error).message).toMatch(/too complex/i);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("refuses circular references and over-deep reference chains", () => {
    expect(() => sanitizeSvg(svg('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>'))).toThrow(SvgLimitError);
    let defs = '<rect id="d0" width="1" height="1"/>';
    const depth = SVG_LIMITS_LOCAL.maxRefDepth + 2;
    for (let i = 1; i <= depth; i++) defs += `<g id="d${i}"><use href="#d${i - 1}"/></g>`;
    expect(() => sanitizeSvg(svg(`<defs>${defs}</defs><use href="#d${depth}"/>`))).toThrow(/depth|nest/i);
  });

  it("caps reference expansion, url(#...) patterns included", () => {
    // 12 nested patterns, each painting 4 rects with the pattern below: 4^12 shapes expanded.
    let defs = '<pattern id="p0" width="1" height="1"><rect width="1" height="1"/></pattern>';
    for (let i = 1; i <= 12; i++) defs += `<pattern id="p${i}" width="1" height="1">${`<rect width="1" height="1" fill="url(#p${i - 1})"/>`.repeat(4)}</pattern>`;
    expect(() => sanitizeSvg(svg(`<defs>${defs}</defs><rect width="10" height="10" fill="url(#p12)"/>`))).toThrow(SvgLimitError);
  });
});

describe("SVG complexity limits: demo profile (strict)", () => {
  const L = SVG_LIMITS_DEMO;
  it("caps <use> elements, element count and expansion", () => {
    const uses = (n: number) => svg(`<defs><rect id="r" width="1" height="1"/></defs>${'<use href="#r"/>'.repeat(n)}`);
    expect(() => sanitizeSvg(uses(L.maxUse), L)).not.toThrow();
    expect(() => sanitizeSvg(uses(L.maxUse + 1), L)).toThrow(/use/i);
    expect(() => sanitizeSvg(svg('<rect width="1" height="1"/>'.repeat(L.maxElements + 1)), L)).toThrow(SvgLimitError);
    expect(() => sanitizeSvg(REALISTIC.radial51!(), L)).toThrow(SvgLimitError);
  });

  it("setSvgLimits switches the profile prepareImage uses", () => {
    setSvgLimits(SVG_LIMITS_DEMO);
    expect(() => prepareImage(Buffer.from(REALISTIC.sprite60!(), "utf8"))).toThrow(UnsupportedMediaError);
    setSvgLimits(SVG_LIMITS_LOCAL);
    expect(() => prepareImage(Buffer.from(REALISTIC.sprite60!(), "utf8"))).not.toThrow();
  });
});
