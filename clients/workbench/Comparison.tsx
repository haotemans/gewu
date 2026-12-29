import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { toolFocus } from "./ReaderControls";
import { Bar, Plot } from "nsh/base/plot";
import type { Quantity } from "./passages";
import { tabularNums, tokens as t } from "./theme";

const row = { flexDirection: "row", alignItems: "center" } as const;
const caption = () => ({ fontSize: 12.5, color: t.secondary });

// Scrubbing the chart can change the readout, but only an explicit action
// on a label may change which passage will be used for a note or guide.
export function Comparison(p: {
  data: Quantity[]; index: number; inspect: (i: number) => void; select: (i: number) => void;
  testID: string; label: string;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Plot data={p.data} y="value" xScale={{ type: "band", paddingInner: 0.35, paddingOuter: 0.18 }}
        yScale={{ type: "linear", domain: [0, Math.max(0.000001, ...p.data.map((d) => d.value)) * 1.23] }}
        accessibilityLabel={p.label}
        accessibilityValue={{ text: p.data[p.index]?.label + " " + p.data[p.index]?.display }}
        testID={p.testID} interactive style={{ height: 140 }}
        onHoverChange={(e) => { if (e.index !== null && p.data[e.index]) p.inspect(e.index); }}>
        <Bar value="value" label="display" inactiveOpacity={0.45}
          cornerRadii={{ topLeft: 7, topRight: 7 }} backgroundStyle={{ backgroundImage: t.brandGradient }}
          labelStyle={{ ...caption(), ...tabularNums, fontWeight: 600, color: t.ink }} />
      </Plot>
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
