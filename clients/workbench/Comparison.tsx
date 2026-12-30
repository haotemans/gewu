import { computed, Image, platform, signal, Text, View } from "nsh";
import { paint, vectorImage } from "./VectorImage";
import { Button } from "nsh/base";
import { toolFocus } from "./ReaderControls";
import { Bar, Line, Plot } from "nsh/base/plot";
import type { Quantity } from "./passages";
import { tabularNums, tokens as t } from "./theme";

const row = { flexDirection: "row", alignItems: "center" } as const;
const caption = () => ({ fontSize: 12.5, color: t.secondary });
const plotHeight = 140;
const bandGap = 0.35;

// Scrubbing the chart can change the readout, but only an explicit action
// on a label may change which passage will be used for a note or guide.
export function Comparison(p: {
  data: Quantity[]; index: number; inspect?: (i: number) => void; select: (i: number) => void;
  testID: string; label: string; line?: boolean;
}) {
  const windows = platform.os === "windows";
  const width = signal(0);
  // Plot reports both pointer and keyboard exploration. In a study pack
  // this is a temporary tooltip, never a change to the cited data row.
  const hovering = signal<number | null>(null);
  const shown = () => p.data[hovering() ?? p.index] ?? p.data[p.index];
  const reading = () => shown()?.label + "　" + shown()?.display;
  const labelFits = computed(() => !width() || p.data.every((d) =>
    (Array.from(d.display).length * 8 + 10) * p.data.length <= width()
  ));
  const peak = computed(() => Math.max(0,...p.data.map((d) => d.value)));
  const floor = computed(() => Math.min(0,...p.data.map((d) => d.value)) * 1.23);
  const ceiling = computed(() => peak() ? peak() * 1.23 : -floor() * 0.14 || 1);
  const y = (value: number) => (ceiling()-value) * plotHeight / (ceiling()-floor());
  const lineImage = () => {
    const x = (i: number) => (i+0.5)*400 / p.data.length;
    const path = p.data.map((d,i) => (i ? "L" : "M") + x(i) + "," + y(d.value)).join(" ");
    const dots = p.data.map((d,i) => `<circle cx="${x(i)}" cy="${y(d.value)}" r="${i===p.index ? 5 : 3}" fill="${paint(t.mistBlue)}"/>`).join("");
    return vectorImage(400,plotHeight,`<path d="${path}" stroke="${paint(t.mistBlue)}" stroke-width="2.5"/>${dots}`);
  };
  return (
    <View style={{ gap: 6 }} onLayout={(event) => width.set(event.bounds.size.width)}>
      <View style={{ height: plotHeight }}>
        {/* Some Windows Direct2D surfaces lose Canvas fills. Keep Plot's
            labels, pointer tracking and keyboard navigation. Half a gap at
            either edge puts its band centers exactly over these equal cells. */}
        <If when={floor()<0}>
          <View style={{ position:"absolute",top:y(0),width:"100%",height:1,backgroundColor:t.borderStrong,pointerEvents:"none" }} />
        </If>
        <If when={windows && !!p.line}>
          <Image src={lineImage()} fadeDuration={0}
            style={{objectFit:"fill",position:"absolute",top:0,left:0,width:"100%",height:plotHeight,pointerEvents:"none"}} />
        </If>
        <If when={windows && !p.line}>
          <View style={{ ...row, position: "absolute", top: 0, left: 0, width: "100%",
            height: plotHeight, alignItems: "flex-end", pointerEvents: "none" }}>
            <Each of={p.data} key={(d) => d.label}>
              {(d, i) => (
                <View style={{ flex: 1, height:plotHeight, alignItems: "center" }}>
                  <View testID={p.testID + "-bar-" + i()} style={{
                    width: `${(1 - bandGap) * 100}%`, marginTop:Math.min(y(0),y(d().value)),
                    height: Math.abs(y(0)-y(d().value)),
                    borderTopLeftRadius: 7, borderTopRightRadius: 7, backgroundColor: t.mistBlue,
                    opacity: i() === p.index ? 1 : 0.65,
                  }} />
                </View>
              )}
            </Each>
          </View>
        </If>
        <Plot data={p.data} y="value" xScale={{ type: "band", paddingInner: bandGap, paddingOuter: bandGap / 2 }}
          yScale={{ type: "linear", domain: [floor(), ceiling()] }}
          accessibilityLabel={p.label}
          accessibilityValue={{ text: reading() }}
          tooltipPlacement="pointer"
          tooltipContent={p.inspect ? undefined : (
            <View style={{ borderRadius: 8, borderWidth: 1, borderColor: t.borderStrong, paddingHorizontal: 10,
              paddingVertical: 6, backgroundColor: t.paper, maxWidth: 230, pointerEvents: "none" }}>
              <Text style={{ ...caption(), ...tabularNums, color: t.ink, fontWeight: 600, numberOfLines: 2 }}>{reading()}</Text>
            </View>
          )}
          testID={p.testID} interactive style={{ height: plotHeight }}
          onHoverChange={({ index }) => {
            if (p.inspect) {
              if (index !== null && p.data[index]) p.inspect(index);
            } else hovering.set(index);
          }}>
          <If when={!!p.line} else={
            <Bar value="value" label={labelFits() ? "display" : undefined} inactiveOpacity={0.45}
            cornerRadii={{ topLeft: 7, topRight: 7 }} style={windows ? { fill: "none" } : undefined}
            backgroundStyle={windows ? undefined : { backgroundImage: t.brandGradient }}
              labelStyle={{ ...caption(), ...tabularNums, fontWeight: 600, color: t.ink }} />
          }>
            <Line y="value" curve="linear" dot={!windows} style={{stroke:windows?"none":t.mistBlue,strokeWidth:2.5}}
              dotStyle={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.mistBlue, borderColor: t.paper, borderWidth: 2 }}
              hoverDotStyle={{ width: 13, height: 13, borderRadius: 7, backgroundColor: t.lavender, borderColor: t.paper, borderWidth: 2 }} />
          </If>
        </Plot>
      </View>
      <View style={{ ...row, gap: 0 }}>
        <Each of={p.data} key={(d) => d.label}>
          {(d, i) => (
            <Button selected={i() === p.index} accessibilityLabel={d().label + " " + d().display}
              style={{ flex: 1, padding: 5, minHeight: 30, borderWidth: 1, borderColor: "transparent",
                justifyContent:"center", backgroundColor: t.paper, borderRadius: 8 }}
              selectedStyle={{ backgroundColor: t.mistBlueSoft }} hoverStyle={{ borderColor: t.mistBlueBorder }}
              focusVisibleStyle={toolFocus()} activeStyle={{ opacity: 0.72 }} onPress={() => p.select(i())}>
              <Text style={{ ...caption(), numberOfLines: 2, textAlign: "center", color: i() === p.index ? t.mistBlueText : t.secondary }}>
                {d().label}
              </Text>
              <If when={!!p.line && labelFits()}>
                <Text style={{ ...caption(), ...tabularNums, fontWeight: 600, color: t.ink, textAlign: "center" }}>
                  {d().display}
                </Text>
              </If>
            </Button>
          )}
        </Each>
      </View>
    </View>
  );
}
