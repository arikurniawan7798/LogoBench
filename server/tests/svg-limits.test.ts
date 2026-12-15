import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeSvg, SvgLimitError, SVG_LIMITS } from "../src/svg.js";
import { prepareImage, UnsupportedMediaError } from "../src/projects.js";
import { makeFavicons } from "../src/export/favicon.js";

const fixture = (name: string) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name));
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`;

describe("SVG complexity limits", () => {
  it("refuses the 1.7 KB nested <use> fan-out fixture quickly, before any rendering", async () => {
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

  it("caps the number of <use> elements", () => {
    const uses = (n: number) => svg(`<defs><rect id="r" width="1" height="1"/></defs>${'<use href="#r"/>'.repeat(n)}`);
    expect(() => sanitizeSvg(uses(SVG_LIMITS.maxUse))).not.toThrow();
    expect(() => sanitizeSvg(uses(SVG_LIMITS.maxUse + 1))).toThrow(/use/i);
  });

  it("caps the total element count", () => {
    expect(() => sanitizeSvg(svg('<rect width="1" height="1"/>'.repeat(SVG_LIMITS.maxElements - 1)))).not.toThrow();
    expect(() => sanitizeSvg(svg('<rect width="1" height="1"/>'.repeat(SVG_LIMITS.maxElements + 1)))).toThrow(SvgLimitError);
  });

  it("caps the expanded size of references (url(#...) patterns too), not just <use>", () => {
    // 10 nested patterns, each painting 4 rects with the pattern below: few elements, 4^10 expansion.
    let defs = '<pattern id="p0" width="1" height="1"><rect width="1" height="1"/></pattern>';
    for (let i = 1; i <= 10; i++) defs += `<pattern id="p${i}" width="1" height="1">${`<rect width="1" height="1" fill="url(#p${i - 1})"/>`.repeat(4)}</pattern>`;
    expect(() => sanitizeSvg(svg(`<defs>${defs}</defs><rect width="10" height="10" fill="url(#p10)"/>`))).toThrow(SvgLimitError);
  });

  it("caps the depth of reference chains", () => {
    let defs = '<rect id="d0" width="1" height="1"/>';
    for (let i = 1; i <= SVG_LIMITS.maxRefDepth + 2; i++) defs += `<g id="d${i}"><use href="#d${i - 1}"/></g>`;
    expect(() => sanitizeSvg(svg(`<defs>${defs}</defs><use href="#d${SVG_LIMITS.maxRefDepth + 2}"/>`))).toThrow(/depth|nest/i);
  });

  it("refuses circular references", () => {
    expect(() => sanitizeSvg(svg('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>'))).toThrow(SvgLimitError);
  });

  it("leaves ordinary logos alone: gradients and a few uses", () => {
    const ok = svg(
      '<defs><linearGradient id="g"><stop offset="0"/><stop offset="1"/></linearGradient><path id="leaf" d="M0 0L1 1"/></defs>' +
        '<rect width="10" height="10" fill="url(#g)"/><use href="#leaf"/><use xlink:href="#leaf" xmlns:xlink="http://www.w3.org/1999/xlink"/>' +
        '<circle r="2" style="fill:url(#g)"/>',
    );
    expect(sanitizeSvg(ok)).toContain("linearGradient");
  });
});
