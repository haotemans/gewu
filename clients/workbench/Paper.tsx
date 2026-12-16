import { effect, View, Image, Canvas, signal, Scroll, type ScrollRef } from "nsh";
import type { Box, Page } from "./sdk";
import { revealPdf } from "./pdfReveal";

// All display coordinates are in the same top-down space as the text layer.
export function Paper(props: {
  whole: boolean;
  zoom?: number;
  toggleZoom: () => void;
  locating: boolean;
  page: Page;
  highlights: Box[];
  pick: (index: number) => void;
}) {
  let scroll: ScrollRef | undefined;
  const w = signal(1),
    h = signal(1);
  const fitWhole = () => props.whole && props.zoom === undefined;
  const zoomScale = () => (props.zoom ?? 100) / 100;
  const scale = () =>
    fitWhole() ? Math.min(w() / props.page.width, h() / props.page.height) : w() / props.page.width;
  // Scroll only on navigation or explicit citation jumps, never while selecting words.
  let lastPage: Page | undefined, lastFit: boolean | undefined;
  effect(() => {
    const p = props.page;
    if (!p) return;
    const target = props.locating ? props.highlights[0] : undefined;
    const reset = lastPage !== p || lastFit !== fitWhole();
    lastPage = p;
    lastFit = fitWhole();
    if (!reset && !target) return;
    const fit = scale(), zoom = zoomScale(), viewport = { width: w(), height: h() };
    const timer = setTimeout(() => revealPdf(scroll, p, viewport, fit, zoom, target), 0);
    return () => clearTimeout(timer);
  });
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: "#f1f2f7",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 10,
        overflow: "hidden",
      }}
      onLayout={(e) => {
        w.set(Math.max(1, e.bounds.size.width - 8));
        h.set(Math.max(1, e.bounds.size.height - 8));
      }}
    >
      <Scroll
        ref={scroll}
        minimumZoomScale={0.5}
        maximumZoomScale={4}
        zoomScale={zoomScale()}
        bouncesZoom={false}
        centerContent
        style={{ width: w(), height: h() }}
      >
        <View
          testID="pdf-page"
          style={{
            width: props.page.width * scale(),
            height: props.page.height * scale(),
            backgroundColor: "#ffffff",
          }}
          onPress={(e) => {
            if (e.clickCount === 2) {
              props.toggleZoom();
              return;
            }
            const x = e.position.x / scale(),
              y = e.position.y / scale();
            const index = props.page.words.findIndex(
              (b) => b.left - 1 <= x && x <= b.right + 1 && b.top - 1 <= y && y <= b.bottom + 1,
            );
            props.pick(index);
          }}
        >
          <Image src={props.page.src} fadeDuration={0} style={{ flex: 1, pointerEvents: "none" }} />
          <Canvas
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}
            draw={(c) => {
              c.scale(scale(), scale());
              c.fillStyle = "#ffc62966";
              for (const b of props.highlights) c.fillRect(b.left, b.top, b.right - b.left, b.bottom - b.top);
            }}
          />
        </View>
      </Scroll>
    </View>
  );
}
