import { token, Canvas, Image, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { type Shape, type SlideView } from "./office";
import { Tool, rail, toolFocus } from "./ReaderControls";
import { exactExcerpt } from "./passages";
import { tokens as t } from "./theme";

const face = () => ({ fontSize: 12.5, color: t.secondary, lineHeight: 19 });
function content(shape: Shape) { return shape.lines.map((line) => line.text).join("\n"); }
const vector = (s: Shape) => s.kind !== "rect" && s.kind !== "rounded" && s.asset == null;

function inset(s: Shape, scale: number) {
  return s.kind === "line" ? Math.max(s.startArrow || s.endArrow ? scale*8 : 0, (s.lineWidth ?? 1)*scale, 1) : 0;
}
function Geometry(p: { shape: Shape; scale: number }) {
  return (
    <Canvas style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", pointerEvents: "none" }}
      draw={(cx,{ width, height }) => {
        const s = p.shape;
        const thickness = Math.max(0.6,(s.lineWidth ?? 1) * p.scale);
        cx.lineWidth = thickness;
        cx.lineJoin = "round";
        if (s.flipX) { cx.translate(width,0); cx.scale(-1,1); }
        if (s.flipY) { cx.translate(0,height); cx.scale(1,-1); }
        const pad = s.stroke ? Math.min(thickness/2,width/2,height/2) : 0;
        const w = width-2*pad, h = height-2*pad;
        cx.translate(pad,pad);
        cx.beginPath();
        if (s.kind === "line") {
          cx.strokeStyle = s.stroke ?? s.fill ?? token("document-stroke");
          const dx = s.w * p.scale, dy = s.h * p.scale;
          const arrow = Math.min(9*p.scale + thickness, Math.hypot(dx,dy)*0.28);
          const x = (w-dx)/2, y = (h-dy)/2;
          cx.moveTo(x,y);
          cx.lineTo(w-x,h-y);
          function tip(x: number,y: number,angle: number) {
            for (const a of [angle-0.48,angle+0.48]) {
              cx.moveTo(x,y);
              cx.lineTo(x + Math.cos(a)*arrow, y + Math.sin(a)*arrow);
            }
          }
          const slope = Math.atan2(h-2*y,w-2*x);
          if (s.startArrow) tip(x,y,slope);
          if (s.endArrow) tip(w-x,h-y,slope+Math.PI);
          cx.stroke();
          return;
        }
        if (s.kind === "ellipse") cx.ellipse(w/2,h/2,w/2,h/2,0,0,Math.PI*2);
        else {
          const path = s.kind === "diamond" ? [[0,0.5],[0.5,0],[1,0.5],[0.5,1]] :
            s.kind === "triangle" ? [[0.5,0],[1,1],[0,1]] :
            [[0,0.25],[0.68,0.25],[0.68,0],[1,0.5],[0.68,1],[0.68,0.75],[0,0.75]];
          path.forEach(([x,y],i) => {
            if (s.kind === "leftArrow" || s.kind === "upArrow") x = 1-x;
            if (s.kind === "upArrow" || s.kind === "downArrow") [x,y] = [y,x];
            if (!i) cx.moveTo(x*w,y*h);
            else cx.lineTo(x*w,y*h);
          });
          cx.closePath();
        }
        if (s.fill) { cx.fillStyle = s.fill; cx.fill(); }
        if (s.stroke) { cx.strokeStyle = s.stroke; cx.stroke(); }
      }} />
  );
}

export function SlideDocument(p: {
  page: SlideView; text: string; zoom: number; focus: string; select: (text: string, issue?: string) => void; openText: () => void;
}) {
  const width = signal(700), height = signal(520), current = signal(-1), notice = signal("");
  const scale = () => Math.max(0.04,Math.min((width()-32)/p.page.width,(height()-32)/p.page.height)) * p.zoom;
  const size = (px: number) => px * scale();
  const w = () => size(p.page.width), h = () => size(p.page.height);
  const selected = (s: Shape, i: number) => current() === i || !!p.focus && content(s).includes(p.focus);
  function pick(s?: Shape, index?: number) {
    const next = index !== undefined && current() !== index ? index : -1;
    notice.set("");
    try {
      if (next >= 0 && s && !content(s).trim()) throw Error("empty shape");
      const text = next < 0 || !s ? "" : exactExcerpt(p.text, content(s));
      current.set(next);
      p.select(text);
    } catch {
      current.set(-1);
      notice.set("此文本框无法与索引一一对应。请切换到文字视图后划选。");
      p.select("",notice());
    }
  }
  return (
    <View style={{ flex: 1, gap: 9 }}>
      <View style={{ flex: 1, overflow: "hidden", backgroundColor: token("page-surround"), borderRadius: 12,
        alignItems: "center", justifyContent: "center" }}
        onLayout={(e) => { width.set(e.bounds.size.width); height.set(e.bounds.size.height); }}>
        <Scroll style={{ width: Math.min(width(),w()+32), height: Math.min(height(),h()+32) }}>
          <Scroll horizontal style={{ width: Math.min(width(),w()+32), height: h()+32 }}>
            <View testID="slide-canvas" style={{ margin: 16, width: w(), height: h(), overflow: "hidden",
              backgroundColor: p.page.fill, boxShadow: t.pageShadow }}>
              <Each of={p.page.shapes} key="index">
                {(s, i) => (
                  <View style={{
                    position: "absolute", left: size(s().x)-inset(s(),scale()), top: size(s().y)-inset(s(),scale()),
                    width: Math.max(1,size(s().w)+2*inset(s(),scale())), height: Math.max(1,size(s().h)+2*inset(s(),scale())),
                    borderRadius: s().kind === "ellipse" ? 999 : s().kind === "rounded" ? size(Math.min(s().w,s().h))*0.09 : 0,
                    transform: s().rotation ? [{ rotate: s().rotation + "deg" }] : undefined,
                    borderColor: s().stroke ?? "transparent", borderWidth: s().stroke && !vector(s()) ? Math.max(0.5,size(s().lineWidth ?? 1)) : 0,
                    backgroundColor: vector(s()) ? "transparent" : (s().fill ?? "transparent"),
                    pointerEvents: s().lines.length ? "auto" : "none", overflow: "hidden",
                  }}>
                    <If when={vector(s())}><Geometry shape={s()} scale={scale()} /></If>
                    <If when={s().asset != null}>
                      <Image src={p.page.assets[s().asset!]} fadeDuration={0}
                        style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "fill" }} />
                    </If>
                    <If when={!!s().lines.length}>
                      <Button onPress={() => pick(s(),i())} selected={selected(s(),i())}
                        testID={"slide-shape-" + i()} accessibilityLabel={"选择文本框 " + content(s()).slice(0,64)}
                        style={{ flex: 1, justifyContent: s().anchor === "center" ? "center" : s().anchor === "bottom" ? "flex-end" : "flex-start",
                          paddingTop: size(s().top ?? 2), paddingBottom: size(s().bottom ?? 2),
                          paddingLeft: size(s().left ?? 3), paddingRight: size(s().right ?? 3) }}
                        hoverStyle={{ backgroundColor: t.mistBlueSoft }} focusVisibleStyle={toolFocus()}
                        selectedStyle={{ boxShadow: "inset 0 0 0 1.5px " + token("ring"), backgroundColor: t.mistBlueHover }}>
                        <Each of={s().lines} key="index">
                          {(line) => (
                            <Text style={{ color: line().color ?? token("document-ink"), fontSize: Math.max(3,size(line().size)),
                              fontWeight: line().bold ? 700 : 400, fontStyle: line().italic ? "italic" : "normal",
                              lineHeight: Math.max(4,size(line().size*1.22)), textAlign: line().align }}>
                              {(line().marker ? line().marker + " " : "") + line().text}
                            </Text>
                          )}
                        </Each>
                      </Button>
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </Scroll>
      </View>
      <View style={{ ...rail, gap: 10 }}>
        <Text style={{ ...face(), flex: 1, color: notice() ? t.creamText : t.secondary, numberOfLines: 2 }}>
          {notice() || (current() < 0 ? "点文字框选择原文，切换到文字视图可划选句子。" :
            "已选文本框  ·  " + content(p.page.shapes[current()]))}
        </Text>
        <If when={current() >= 0}><Tool name="取消选择文本框" icon="x" onPress={() => pick()} /></If>
        <Tool label="文字视图" icon="file-text" onPress={p.openText} />
      </View>
    </View>
  );
}
