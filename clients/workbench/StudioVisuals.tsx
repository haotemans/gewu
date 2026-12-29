import { Canvas, computed, Image, Path2D, platform, reduceMotion, Scroll, signal, Text, token, View } from "nsh";
import { Button, Dialog, Slider, Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./Art";
import { rail, Tool, toolFocus } from "./ReaderControls";
import { tabularNums, tokens as t } from "./theme";
import { paint, vectorImage } from "./VectorImage";

export type VisualExperimentKind = "softmax_scale" | "mha_flow" | "damping_curve";

export type VisualExperiment = {
  id: string;
  kind: VisualExperimentKind;
  tag: string;
  title: string;
  subtitle: string;
};

export const defaultVisualExperiments: VisualExperiment[] = [
  {
    id: "vis-softmax", kind: "softmax_scale", tag: "注意力权重",
    title: "为什么将点积除以 √d_k？",
    subtitle: "拖动维度，切换缩放方式，比较四个词元的 Softmax 权重。",
  },
  {
    id: "vis-mha", kind: "mha_flow", tag: "节点图",
    title: "多头注意力怎样汇合？",
    subtitle: "点击图中的投影、注意力头或输出，逐步查看数据流。",
  },
  {
    id: "vis-damping", kind: "damping_curve", tag: "响应曲线",
    title: "二阶系统的阶跃响应",
    subtitle: "调节阻尼比 ζ，观察超调量和收敛速度如何变化。",
  },
];

const sliderProps = () => ({
  trackStyle: { height: 24, justifyContent: "center" as const },
  indicatorStyle: { height: 5, borderRadius: 999, backgroundColor: t.borderStrong },
  rangeStyle: { borderRadius: 999, backgroundColor: t.mistBlue, backgroundImage: t.brandGradient },
  thumbStyle: { width: 16, height: 16, borderRadius: 9, backgroundColor: t.paper,
    borderWidth: 2, borderColor: t.mistBlueText, boxShadow: t.lift },
});
const frame = () => ({ backgroundColor: t.paperSubtle, borderRadius: 10, borderColor: t.borderSubtle,
  borderWidth: 1, padding: 9, gap: 7 });
const small = () => ({ fontSize: 12, lineHeight: 18, color: t.secondary });
const number = () => ({ ...small(), fontWeight: 600, color: t.ink, ...tabularNums });

// A fixed, illustrative set of normalized scores. Switching on scaling
// divides the same logits by sqrt(d_k) before the stable Softmax.
export function attentionWeights(dk: number, scaled: boolean) {
  const factor = scaled ? 1 : Math.sqrt(dk);
  const logits = [1.35, 0.45, -0.3, -0.85].map((v) => v * factor);
  const max = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - max));
  const sum = exps.reduce((a,b) => a+b, 0);
  return exps.map((v) => v/sum);
}

function percent(probability: number) {
  if (probability < 0.001 && probability > 0) return "<0.1%";
  if (probability > 0.999 && probability < 1) return ">99.9%";
  return (probability*100).toFixed(1) + "%";
}

function SoftmaxExperiment(p: {
  picked: () => number; setPicked: (v: number) => void; dk: () => number; setDk: (v: number) => void;
  scaled: () => boolean; toggleScaled: () => void; large?: boolean;
}) {
  const weights = computed(() => attentionWeights(p.dk(),p.scaled()));
  const focused = () => weights()[0] > 0.88;
  const picked = p.picked;
  return (
    <View style={{ gap: 10 }}>
      <View style={frame()}>
        <View style={{ ...rail, justifyContent: "space-between" }}>
          <Text style={number()}>{p.scaled() ? "已缩放" : "原始点积"}</Text>
          <Text style={{ ...small(), color: focused() ? t.blushText : t.mistBlueText }}>
            {focused() ? "权重集中" : "权重较分散"}
          </Text>
        </View>
        <View style={{ ...rail, alignItems: "flex-end", gap: 2, height: p.large ? 172 : 122 }}>
          <Each of={[0,1,2,3]} key={(i) => i}>
            {(i) => {
              const value = () => weights()[i()];
              const active = () => picked() === i();
              return (
                <Button onPress={() => p.setPicked(active() ? -1 : i())} selected={active()}
                  accessibilityLabel={"词元 " + (i()+1) + " 的权重 " + percent(value())}
                  style={{ flex: 1, height: "100%", justifyContent: "flex-end", alignItems: "center", gap: 4,
                    borderWidth: 1, borderColor: active() ? t.mistBlueBorder : "transparent",
                    backgroundColor: active() ? t.mistBlueSoft : "transparent", borderRadius: 7, paddingVertical: 3 }}
                  focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }}>
                  <Text style={{ ...number(), fontSize: p.large ? 13 : 10.5, numberOfLines: 1 }}>{percent(value())}</Text>
                  <View style={{ width: "64%", maxWidth: 56, height: Math.max(3,value()*(p.large ? 116 : 66)),
                    borderRadius: 5, backgroundColor: i() ? t.lavender : focused() ? t.blushPink : t.mistBlue }} />
                  <Text style={{ ...small(), fontSize: p.large ? 12 : 11 }}>{"词元 " + (i()+1)}</Text>
                </Button>
              );
            }}
          </Each>
        </View>
        <If when={picked() >= 0}>
          <Text style={small()}>{"词元 " + (picked()+1) + " 的权重为 " + weights()[picked()]?.toFixed(5) +
            "，会按这个比例混合它的值向量。"}</Text>
        </If>
      </View>
      <View style={{ ...rail, gap: 9 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={number()}>{"维度 d_k = " + p.dk()}</Text>
          <Slider accessibilityLabel="向量维度 d_k" min={4} max={512} step={4} value={p.dk()}
            onChange={(e) => { if (typeof e.value === "number") p.setDk(e.value); }} {...sliderProps()} />
        </View>
        <Toggle pressed={p.scaled()} onChange={p.toggleScaled} accessibilityLabel="切换点积缩放"
          style={{ paddingHorizontal: 8, minHeight: 34, justifyContent: "center", borderWidth: 1, borderRadius: 8,
            borderColor: p.scaled() ? t.mistBlueBorder : t.borderStrong, backgroundColor: t.paper }}
          pressedStyle={{ backgroundColor: t.mistBlueSoft }} hoverStyle={{ backgroundColor: t.hover }}
          focusVisibleStyle={toolFocus()}>
          <Text style={{ ...number(), fontSize: 11.5, color: p.scaled() ? t.mistBlueText : t.secondary }}>
            {p.scaled() ? "已除以 √d_k ✓" : "开启 ÷ √d_k"}
          </Text>
        </Toggle>
      </View>
    </View>
  );
}

type MhaNode = "qkv" | "heads" | "concat" | "syntax" | "reference" | "meaning";
const mhaInfo: Record<MhaNode, { label: string; title: string; desc: string }> = {
  qkv: { label: "Q K V", title: "线性投影 Q / K / V",
    desc: "以 512 维输入和 8 个头为例，每个头各自得到 64 维的查询、键和值向量。" },
  heads: { label: "并行多头", title: "并行多头子空间",
    desc: "每个头独立计算注意力。图中用三个例子演示可能学到的关系，实际各头的分工由训练决定。" },
  syntax: { label: "句法", title: "头 1 · 句法示例", desc: "读到“花开了”中的“开”时，一个头可能更多关注主语“花”。" },
  reference: { label: "指代", title: "头 2 · 指代示例", desc: "读到“小林进门，他放下书”中的“他”时，一个头可能更关注“小林”。" },
  meaning: { label: "语义", title: "头 3 · 语义示例", desc: "读到“河边的银行”时，模型需要结合上下文判断词义。不同头可以利用不同的上下文线索。" },
  concat: { label: "Concat × W_O", title: "拼接与输出投影 W_O",
    desc: "将 8 个 64 维输出沿特征维拼接为 512 维，再经输出投影融合各头的信息。" },
};
const heads = ["syntax", "reference", "meaning"] as const;

function MhaFlowExperiment(p: { node: () => MhaNode; setNode: (n: MhaNode) => void; large?: boolean }) {
  const cur = () => mhaInfo[p.node()];
  const grouped = () => p.node() !== "qkv" && p.node() !== "concat";
  const lit = (k: MhaNode) => p.node() === k || p.node() === "heads";
  const color = (i: number) => [t.mistBlueText,t.lavenderText,t.blushText][i];
  function branches(input: boolean) {
    const drawing = () => heads.map((k,i) => {
      const y = 20+40*i;
      const path = input ? `M0 60 C20 60 20 ${y} 40 ${y}` : `M0 ${y} C20 ${y} 20 60 40 60`;
      const active = lit(k) || p.node() === (input ? "qkv" : "concat");
      return `<path d="${path}" stroke="${paint(active ? color(i) : t.borderStrong)}" stroke-width="1.8"/>`;
    }).join("");
    return <Image src={vectorImage(40,120,drawing())} fadeDuration={0}
      style={{ width: "11%", height: "100%", objectFit: "fill", pointerEvents: "none" }} />;
  }
  function edge(k: "qkv" | "concat", label: string, desc: string) {
    const active = () => p.node() === k;
    return (
      <Button accessibilityLabel={"图中" + desc} selected={active()} onPress={() => p.setNode(k)}
        style={{ width: "24%", minHeight: 52, paddingVertical: 6, borderRadius: 8, gap: 2,
          alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: t.mistBlueBorder,
          backgroundColor: active() ? t.mistBlueText : t.paper }}
        hoverStyle={{ borderColor: t.mistBlueText }} focusVisibleStyle={toolFocus()}>
        <Text style={{ fontSize: p.large ? 13 : 11, fontWeight: 650, color: active() ? t.paper : t.ink }}>{label}</Text>
        <Text style={{ fontSize: 11, color: active() ? t.paper : t.secondary }}>{desc}</Text>
      </Button>
    );
  }
  return (
    <View style={{ gap: 9 }}>
      <View style={frame()}>
        <View style={{ ...rail, gap: 0, height: p.large ? 162 : 120 }}>
          {edge("qkv","Q K V","投影")}
          {branches(true)}
          <View style={{ width:"30%", height: "100%" }}>
            <Each of={heads} key={(k) => k}>
              {(k,i) => (
                <View style={{ flex: 1, justifyContent: "center" }}>
                  <Button accessibilityLabel={"查看" + mhaInfo[k()].label + "示例"} selected={p.node()===k()}
                    onPress={() => p.setNode(k())}
                    style={{ ...rail, justifyContent: "center", borderRadius: 7, minHeight: p.large ? 40 : 32,
                      borderWidth: 1, borderColor: lit(k()) ? color(i()) : t.borderStrong,
                      backgroundColor: lit(k()) ? [t.mistBlueSoft,t.lavenderSoft,t.blushSoft][i()] : t.paper }}
                    focusVisibleStyle={toolFocus()} hoverStyle={{ backgroundColor: t.hover }}>
                    <Text style={{ fontSize: p.large ? 13 : 11, fontWeight: 600, color: color(i()) }}>
                      {(i()+1) + " " + mhaInfo[k()].label}
                    </Text>
                  </Button>
                </View>
              )}
            </Each>
          </View>
          {branches(false)}
          {edge("concat","Concat","输出")}
        </View>
      </View>
      <ToggleGroup accessibilityLabel="注意力计算步骤" style={{ ...rail, padding: 3, gap: 2, borderRadius: 9, backgroundColor: t.track }}>
        <Each of={["qkv","heads","concat"] as const} key={(k) => k}>
          {(k) => (
            <Toggle pressed={p.node() === k() || (k()==="heads" && grouped())} onChange={() => p.setNode(k())}
              accessibilityLabel={mhaInfo[k()].label}
              style={{ alignItems:"center", justifyContent:"center", flex: k() === "concat" ? 1.55 : 1, minHeight: 30,
                borderRadius: 7, borderWidth: 1, borderColor: "transparent" }}
              pressedStyle={{ backgroundColor: t.paper, borderColor: t.borderSubtle }}
              hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}>
              <Text style={{ fontWeight: 600, color: t.ink, fontSize: 11.5, numberOfLines: 1 }}>{mhaInfo[k()].label}</Text>
            </Toggle>
          )}
        </Each>
      </ToggleGroup>
      <View style={{ padding: 10, borderRadius: 10, backgroundColor: t.mistBlueSoft, gap: 3 }}>
        <Text style={{ fontSize: 13, fontWeight: 600, color: t.mistBlueText }}>{cur().title}</Text>
        <Text style={small()}>{cur().desc}</Text>
      </View>
    </View>
  );
}

// Unit step, unit natural frequency, zero initial conditions.
export function responseAt(zeta: number, time: number) {
  if (zeta === 1) return 1 - Math.exp(-time)*(1+time);
  if (zeta < 1) {
    const w = Math.sqrt(1-zeta*zeta);
    return 1 - Math.exp(-zeta*time)*(Math.cos(w*time) + zeta*Math.sin(w*time)/w);
  }
  const r = Math.sqrt(zeta*zeta-1), a = -zeta+r, b = -zeta-r;
  return 1 + (b*Math.exp(a*time) - a*Math.exp(b*time))/(a-b);
}

function curve(zeta: number, width: number, height: number) {
  const base = height-10, unit = (height-20)/1.8;
  const points:string[] = [];
  for (let i=0; i<=96; i++) {
    const x = 6 + (width-12)*i/96;
    const y = base - unit*responseAt(zeta,10*i/96);
    points.push(x.toFixed(2) + " " + y.toFixed(2));
  }
  return { base, target: base-unit, path:"M"+points.join("L") };
}

function ResponsePlot(p: { zeta: number; height: number }) {
  const size = { height: p.height, width: "100%" } as const;
  if (platform.os === "windows") {
    const src = () => {
      const { base, target, path } = curve(p.zeta,320,p.height);
      return vectorImage(320,p.height,
        `<path d="M6 ${base}H314" stroke="${paint(token("chart-rule"))}"/>` +
        `<path d="M6 ${target}H314" stroke-dasharray="4 4" stroke="${paint(t.tertiary)}"/>` +
        `<path d="${path}" stroke-width="2.6" stroke="${paint(t.mistBlueText)}"/>`);
    };
    return <Image src={src()} style={{ ...size, objectFit:"fill" }} fadeDuration={0} />;
  }
  return (
    <Canvas style={size} draw={(c, {width,height}) => {
      const { base, target, path } = curve(p.zeta,width,height);
      c.lineWidth = 1;
      c.strokeStyle = token("chart-rule");
      c.stroke(new Path2D("M6 "+base+"H"+(width-6)));
      c.setLineDash([4,4]);
      c.strokeStyle = t.tertiary;
      c.stroke(new Path2D("M6 "+target+"H"+(width-6)));
      c.setLineDash([]);
      c.lineWidth = 2.6;
      c.lineCap = "round";
      c.lineJoin = "round";
      c.strokeStyle = t.mistBlueText;
      c.stroke(new Path2D(path));
    }} />
  );
}

function DampingExperiment(p: { zeta: () => number; setZeta: (v: number) => void; large?: boolean }) {
  const regime = () => p.zeta() < 1 ? "欠阻尼" : p.zeta() === 1 ? "临界阻尼" : "过阻尼";
  const overshoot = () => p.zeta() < 1 ? percent(Math.exp(-Math.PI*p.zeta()/Math.sqrt(1-p.zeta()**2))) : "0%";
  return (
    <View style={{ gap: 9 }}>
      <View style={frame()}>
        <View style={{ ...rail, justifyContent:"space-between" }}>
          <Text style={number()}>{regime()}</Text>
          <Text style={{ ...number(), color:t.lavenderText }}>{"超调量 " + overshoot()}</Text>
        </View>
        <ResponsePlot zeta={p.zeta()} height={p.large ? 172 : 116} />
        <Text style={small()}>虚线为目标值 1，时间从 0 到 10 秒。</Text>
      </View>
      <View style={{ ...rail, justifyContent:"space-between" }}>
        <Text style={small()}>调节阻尼比 ζ</Text>
        <Text style={number()}>{p.zeta().toFixed(2)}</Text>
      </View>
      <Slider accessibilityLabel="调节阻尼比 ζ" min={0.1} max={1.6} step={0.05} value={p.zeta()}
        onChange={(e) => { if (typeof e.value === "number") p.setZeta(Math.round(e.value*100)/100); }}
        {...sliderProps()} />
      <View style={rail}>
        <Each of={[0.35,1,1.5]} key={(v) => v}>
          {(v) => (
            <Tool label={"ζ = "+v()} selected={p.zeta()===v()} compact grow
              kind="quiet" onPress={() => p.setZeta(v())} />
          )}
        </Each>
      </View>
    </View>
  );
}

// Keep model parameters above the collapsible inspector. Enlarging or
// resizing the graph must never restart an experiment or dismiss the dialog.
export function createVisualLab() {
  const picked = signal(-1);
  const dk = signal(128), scaled = signal(false), mhaNode = signal<MhaNode>("heads");
  const zeta = signal(0.35), expanded = signal<VisualExperiment | undefined>(undefined);

  function renderBody(ex: VisualExperiment, large = false) {
    if (ex.kind === "softmax_scale") return (
      <SoftmaxExperiment picked={picked} setPicked={(v) => picked.set(v)} dk={dk} setDk={(v) => dk.set(v)} scaled={scaled}
        toggleScaled={() => scaled.set(!scaled())} large={large} />
    );
    if (ex.kind === "mha_flow") return (
      <MhaFlowExperiment node={mhaNode} setNode={(n) => mhaNode.set(n)} large={large} />
    );
    return <DampingExperiment zeta={zeta} setZeta={(v) => zeta.set(v)} large={large} />;
  }

  return { expanded, renderBody };
}
type VisualLab = ReturnType<typeof createVisualLab>;

export function StudioVisualLab(p: {
  lab: VisualLab; understood: () => Record<string, boolean>; toggleUnderstood: (id: string) => void;
}) {
  const { expanded, renderBody } = p.lab;
  return (
    <View style={{ gap: 12 }}>
      <Each of={defaultVisualExperiments} key={(ex) => ex.id}>
        {(ex, idx) => (
          <View style={{ borderRadius: 12, backgroundColor:t.paper, borderWidth:1, borderColor:t.hairline, padding:12, gap:10 }}>
            <View style={{ ...rail, justifyContent:"space-between" }}>
              <Text style={{ fontSize:12, fontWeight:650, color:t.mistBlueText, ...tabularNums }}>
                {"0" + (idx()+1) + "   " + ex().tag}
              </Text>
              <Tool name={"放大查看" + ex().title} icon="maximize-2" tip="放大交互图解" onPress={() => expanded.set(ex())} />
            </View>
            <View style={{ gap:5 }}>
              <Text style={{ fontWeight:650, fontSize:14, color:t.ink }}>{ex().title}</Text>
              <Text style={small()}>{ex().subtitle}</Text>
            </View>
            {renderBody(ex())}
            <View style={{ ...rail, paddingTop:8, justifyContent:"flex-end", borderTopWidth:1, borderColor:t.divider }}>
              <Tool icon={p.understood()[ex().id] ? "circle-check" : "check"} selected={p.understood()[ex().id]}
                label={p.understood()[ex().id] ? "已理解" : "标记已理解"} compact kind="subtle"
                onPress={() => p.toggleUnderstood(ex().id)} />
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

export function VisualDialog(p: { lab: VisualLab; height: number }) {
  const { expanded, renderBody } = p.lab;
  return (
    <Dialog open={!!expanded()} animation={reduceMotion() ? "none" : "fade"} accessibilityLabel="交互图解大图"
      onOpenChange={(e) => { if (!e.open) expanded.set(undefined); }} backdropStyle={{ backgroundColor:t.scrim }}
      style={{ margin:"auto", width:"94%", maxWidth:560, borderRadius:14, backgroundColor:t.paper,
        borderWidth:1, borderColor:t.hairline, boxShadow:t.raised }}>
      <Each of={expanded() ? [expanded()!] : []} key={(ex) => ex.id}>
        {(ex) => (
          <>
            <View style={{ ...rail, paddingHorizontal:16, paddingVertical:12, borderBottomWidth:1, borderColor:t.divider }}>
              <Icon name="sliders-horizontal" size={17} color={t.mistBlueText} />
              <Text role="header" style={{ flex:1, marginLeft:5, fontSize:16, fontWeight:650, color:t.ink }}>{ex().title}</Text>
              <Tool icon="x" name="关闭交互图解大图" onPress={() => expanded.set(undefined)} />
            </View>
            <Scroll style={{ maxHeight:Math.max(100,p.height-126) }}>
              <View style={{ padding:16, gap:14 }}>
                <Text style={{ ...small(), fontSize:13.5, lineHeight:21 }}>{ex().subtitle}</Text>
                {renderBody(ex(),true)}
              </View>
            </Scroll>
          </>
        )}
      </Each>
    </Dialog>
  );
}
