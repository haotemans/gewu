import { View, Image, Canvas, signal, Scroll, type ScrollRef } from "nsh";
import type { Box, Page } from "./sdk";

// All display coordinates are in the same top-down space as the text layer.
export function Paper(props: { page: Page; highlights: Box[]; pick: (index: number) => void }) {
  let scroll: ScrollRef | undefined;
  let zoomed = false;
  const w = signal(1),
    h = signal(1);
  const scale = () => Math.min(w() / props.page.width, h() / props.page.height);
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
        w.set(Math.max(1, e.bounds.size.width - 16));
        h.set(Math.max(1, e.bounds.size.height - 16));
      }}
    >
      <Scroll
        ref={scroll}
        minimumZoomScale={1}
        maximumZoomScale={4}
        centerContent
        style={{ width: w(), height: h() }}
      >
        <View
          style={{
            width: props.page.width * scale(),
            height: props.page.height * scale(),
            backgroundColor: "#ffffff",
          }}
          onPress={(e) => {
            if (e.clickCount === 2) {
              zoomed = !zoomed;
              scroll?.zoomTo({ scale: zoomed ? 2 : 1, x: e.position.x, y: e.position.y });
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
