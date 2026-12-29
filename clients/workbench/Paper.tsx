import { platform, token, effect, View, Image, Canvas, signal, Scroll, type ScrollRef } from "nsh";
import type { Box, Page, PdfScrollPosition } from "./sdk";
import { capturePdfPosition, revealPdf } from "./pdfReveal";
import { tokens } from "./theme";

export type PdfCitationFocus = { page: Page };

// All display coordinates are in the same top-down space as the text layer.
export function Paper(props: {
  whole: boolean;
  zoom?: number;
  toggleZoom: () => void;
  viewOrigin: (page: Page) => { position?: PdfScrollPosition; target?: Box };
  moved: (page: Page, position: PdfScrollPosition) => void;
  citationFocus?: PdfCitationFocus;
  didReveal: (focus: PdfCitationFocus, target: Box | undefined) => void;
  page: Page;
  highlights: Box[];
  pick: (index: number) => void;
}) {
  let scroll: ScrollRef | undefined;
  const w = signal(1), h = signal(1), measured = signal(false);
  const fitWhole = () => props.whole && props.zoom === undefined;
  const zoomScale = () => (props.zoom ?? 100) / 100;
  const scale = () =>
    fitWhole() ? Math.min(w() / props.page.width, h() / props.page.height) : w() / props.page.width;
  let lastView: { page: Page; fit: number; zoom: number; width: number; height: number } | undefined;
  let gesturePage: Page | undefined;
  const userScrolled = () => { gesturePage = props.page; };
  effect(() => {
    const p = props.page;
    if (!p || !measured()) return; // Do not consume a pending restore at the initial 1px layout.
    const focus = props.citationFocus;
    const activeFocus = focus?.page === p ? focus : undefined;
    const fit = scale(), zoom = zoomScale(), viewport = { width: w(), height: h() };
    const reset = lastView?.page !== p || lastView.fit !== fit || lastView.zoom !== zoom ||
      lastView.width !== viewport.width || lastView.height !== viewport.height;
    lastView = { page: p, fit, zoom, ...viewport };
    if (!reset && !activeFocus) return;
    // The pending request is distinct from highlight rendering. Don't consume
    // it until the measured Paper has actually issued the native scroll.
    const { target, position } = activeFocus ? { target: props.highlights[0] } : props.viewOrigin(p);
    gesturePage = undefined;
    const timer = setTimeout(() => {
      if (!scroll || props.page !== p || props.citationFocus !== focus) return;
      gesturePage = undefined;
      revealPdf(scroll, p, viewport, fit, zoom, target, position);
      if (activeFocus) props.didReveal(activeFocus, target);
    }, 0);
    return () => clearTimeout(timer);
  });
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: tokens.canvas,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 14,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: tokens.borderSubtle,
        overflow: "hidden",
      }}
      onLayout={(e) => {
        w.set(Math.max(1, e.bounds.size.width - 8));
        h.set(Math.max(1, e.bounds.size.height - 8));
        measured.set(e.bounds.size.width > 8 && e.bounds.size.height > 8);
      }}
    >
      <Scroll
        testID="pdf-scroll"
        ref={scroll}
        minimumZoomScale={0.5}
        maximumZoomScale={4}
        zoomScale={zoomScale()}
        bouncesZoom={false}
        scrollEventThrottle={32}
        onWheel={userScrolled}
        onScrollDragStart={userScrolled}
        onScroll={(e) => {
          const p = props.page, viewport = { width: w(), height: h() };
          if (Math.abs(e.zoomScale - zoomScale()) > 0.01) {
            gesturePage = undefined;
            return; // An unsaved pinch must not be treated as a scroll at the configured scale.
          }
          if (!measured() || gesturePage !== p ||
              Math.abs(e.size.width - viewport.width) > 2 || Math.abs(e.size.height - viewport.height) > 2) return;
          props.moved(p, capturePdfPosition(e.offset, p, viewport, scale() * e.zoomScale));
        }}
        centerContent
        style={{ width: w(), height: h() }}
      >
        <View
          testID="pdf-page"
          style={{
            width: props.page.width * scale(),
            height: props.page.height * scale(),
            backgroundColor: token("document"),
            boxShadow: tokens.pageShadow,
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
          <If when={platform.os === "windows"} else={
            <Canvas
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}
              draw={(c) => {
                c.scale(scale(), scale());
                for (const b of props.highlights) {
                  c.fillStyle = token("annotation-highlight");
                  c.fillRect(b.left, b.top, b.right - b.left, b.bottom - b.top);
                  c.fillStyle = token("annotation-selected");
                  c.fillRect(b.left, b.bottom - 1.5, b.right - b.left, 1.5);
                }
              }}
            />
          }>
            <Each of={props.highlights} key="index">
              {(box) => (
                <View style={{ position: "absolute", pointerEvents: "none",
                  top: box().top*scale(), left: box().left*scale(),
                  width: (box().right-box().left)*scale(), height: (box().bottom-box().top)*scale(),
                  backgroundColor: token("annotation-highlight"),
                  borderBottomWidth: 1.5*scale(), borderBottomColor: token("annotation-selected") }} />
              )}
            </Each>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
