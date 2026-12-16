import type { ScrollRef } from "nsh";
import type { Box, Page } from "./sdk";

type Size = Pick<Page, "width" | "height">;

// Apply the configured scale before a jump. A transient native pinch or pan
// cannot change the coordinate system used to locate a citation.
export function revealPdf(
  scroll: Pick<ScrollRef, "zoomTo" | "scrollTo"> | undefined,
  page: Size,
  viewport: Size,
  fit: number,
  zoom: number,
  target: Pick<Box, "left" | "top"> | undefined,
) {
  if (!scroll) return;
  const scale = fit * zoom;
  const axis = (point: number, extent: number, visible: number, margin: number) =>
    Math.max(0, Math.min(extent * scale - visible, point * scale - visible * margin));
  const x = target ? axis(target.left, page.width, viewport.width, 0.2) : 0;
  const y = target ? axis(target.top, page.height, viewport.height, 0.35) : 0;
  scroll.zoomTo({ scale: zoom, animated: false });
  scroll.scrollTo({ x, y, animated: false });
}
