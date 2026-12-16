import { expect, test } from "nsh/test";
import { revealPdf } from "./pdfReveal";

test("a right-side citation at 400% scrolls both axes after resetting transient pinch", () => {
  const calls: unknown[] = [];
  const scroll = {
    zoomTo: (options: unknown) => calls.push(["zoom", options]),
    scrollTo: (options: unknown) => calls.push(["scroll", options]),
  };
  revealPdf(scroll, { width: 600, height: 800 }, { width: 300, height: 500 },
    0.5, 4, { left: 520, top: 240 });
  expect(calls).toEqual([
    ["zoom", { scale: 4, animated: false }],
    ["scroll", { x: 900, y: 305, animated: false }],
  ]);
  // The target was to the right of the viewport at x=0. It is inside the
  // post-jump viewport without overscrolling past the PDF's right edge.
  expect(520 * 0.5 * 4 - 900).toBe(140);
});

test("fit modes do not pan beyond their page, and ordinary navigation returns to the start", () => {
  const calls: unknown[] = [];
  const scroll = {
    zoomTo: (options: unknown) => calls.push(["zoom", options]),
    scrollTo: (options: unknown) => calls.push(["scroll", options]),
  };
  const page = { width: 600, height: 800 }, viewport = { width: 300, height: 320 };
  revealPdf(scroll, page, viewport, 0.4, 1, { left: 580, top: 790 });
  revealPdf(scroll, page, viewport, 0.5, 2, undefined);
  expect(calls).toEqual([
    ["zoom", { scale: 1, animated: false }],
    ["scroll", { x: 0, y: 0, animated: false }],
    ["zoom", { scale: 2, animated: false }],
    ["scroll", { x: 0, y: 0, animated: false }],
  ]);
});
