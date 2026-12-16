import type { ScrollRef } from "nsh";
import type { Box, Page, PdfScrollPosition } from "./sdk";

type Size = Pick<Page, "width" | "height">;
const PAGE_PPM = 1_000_000; // layout.rs, PAGE_PARTS_PER_MILLION

function clampOffset(point: number, extent: number, visible: number) {
  return Math.max(0, Math.min(Math.max(0, extent - visible), point));
}

export function capturePdfPosition(
  offset: { x: number; y: number }, page: Size, viewport: Size, scale: number,
): PdfScrollPosition {
  const ratio = (point: number, extent: number, visible: number) =>
    !Number.isFinite(point) || extent <= 0 ? 0
      : Math.round(PAGE_PPM * clampOffset(point, extent, visible) / extent);
  return { x_ppm: ratio(offset.x, page.width * scale, viewport.width),
    y_ppm: ratio(offset.y, page.height * scale, viewport.height) };
}

// Apply the configured scale before a jump. A transient native pinch or pan
// cannot change the coordinate system used to locate a citation.
export function revealPdf(
  scroll: Pick<ScrollRef, "zoomTo" | "scrollTo"> | undefined,
  page: Size,
  viewport: Size,
  fit: number,
  zoom: number,
  target: Pick<Box, "left" | "top"> | undefined,
  position?: PdfScrollPosition,
) {
  if (!scroll) return;
  const scale = fit * zoom;
  // Citation jumps take precedence over the last reading origin, even on
  // the same page. The ratios are relative to the scaled page, not this
  // window's scrollbar range, so resizing retains the same page point.
  const x = clampOffset(target ? target.left * scale - viewport.width * 0.2
    : (position?.x_ppm ?? 0) / PAGE_PPM * page.width * scale, page.width * scale, viewport.width);
  const y = clampOffset(target ? target.top * scale - viewport.height * 0.35
    : (position?.y_ppm ?? 0) / PAGE_PPM * page.height * scale, page.height * scale, viewport.height);
  scroll.zoomTo({ scale: zoom, animated: false });
  scroll.scrollTo({ x, y, animated: false });
}
