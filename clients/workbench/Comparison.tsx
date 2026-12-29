import { computed, platform, Text, View } from "nsh";
import { Button } from "nsh/base";
import { toolFocus } from "./ReaderControls";
import { Bar, Plot } from "nsh/base/plot";
import type { Quantity } from "./passages";
import { tabularNums, tokens as t } from "./theme";

const row = { flexDirection: "row", alignItems: "center" } as const;
const caption = () => ({ fontSize: 12.5, color: t.secondary });
const plotHeight = 140;
const bandGap = 0.35;

// Scrubbing the chart can change the readout, but only an explicit action
// on a label may change which passage will be used for a note or guide.
export function Comparison(p: {
  data: Quantity[]; index: number; inspect: (i: number) => void; select: (i: number) => void;
  testID: string; label: string;
}) {
  const windows = platform.os === "windows";
  const ceiling = computed(() => (Math.max(...p.data.map((d) => d.value)) || 1) * 1.23);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ height: plotHeight }}>
        {/* Some Windows Direct2D surfaces lose Canvas fills. Keep Plot's
            labels, pointer tracking and keyboard navigation. Half a gap at
            either edge puts its band centers exactly over these equal cells. */}
        <If when={windows}>
          <View style={{ ...row, position: "absolute", top: 0, left: 0, width: "100%",
            height: plotHeight, alignItems: "flex-end", pointerEvents: "none" }}>
            <Each of={p.data} key={(d) => d.label}>
              {(d, i) => (
                <View style={{ flex: 1, alignItems: "center" }}>
                  <View testID={p.testID + "-bar-" + i()} style={{
                    width: `${(1 - bandGap) * 100}%`, height: plotHeight * d().value / ceiling(),
                    borderTopLeftRadius: 7, borderTopRightRadius: 7, backgroundColor: t.mistBlue,
                    opacity: i() === p.index ? 1 : 0.65,
                  }} />
                </View>
              )}
            </Each>
          </View>
        </If>
        <Plot data={p.data} y="value" xScale={{ type: "band", paddingInner: bandGap, paddingOuter: bandGap / 2 }}
          yScale={{ type: "linear", domain: [0, ceiling()] }}
          accessibilityLabel={p.label}
          accessibilityValue={{ text: p.data[p.index]?.label + " " + p.data[p.index]?.display }}
          testID={p.testID} interactive style={{ height: plotHeight }}
          onHoverChange={(e) => { if (e.index !== null && p.data[e.index]) p.inspect(e.index); }}>
          <Bar value="value" label="display" inactiveOpacity={0.45}
            cornerRadii={{ topLeft: 7, topRight: 7 }} style={windows ? { fill: "none" } : undefined}
            backgroundStyle={windows ? undefined : { backgroundImage: t.brandGradient }}
            labelStyle={{ ...caption(), ...tabularNums, fontWeight: 600, color: t.ink }} />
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
            </Button>
          )}
        </Each>
      </View>
    </View>
  );
}
