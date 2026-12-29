import { token, Canvas, Overlay, Text, View, signal } from "nsh";
import { Slider } from "nsh/base";
import { Icon } from "./Art";
import { glassStrongStyle, tabularNums, tokens } from "./theme";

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
    id: "vis-softmax",
    kind: "softmax_scale",
    tag: "SVG 交互实验",
    title: "直观感受：为什么必须除以 √d_k？",
    subtitle: "拖动维度 d_k 并开关缩放，观察 Softmax 权重与梯度健康度变化",
  },
  {
    id: "vis-mha",
    kind: "mha_flow",
    tag: "节点流图",
    title: "Multi-Head Attention 多子空间并行流图",
    subtitle: "点击任意模块节点，查看线性投影、多头注意力与输出拼接机制",
  },
  {
    id: "vis-damping",
    kind: "damping_curve",
    tag: "响应仿真",
    title: "二阶系统阻尼比 ζ 与阶跃响应",
    subtitle: "拖动阻尼比 ζ，实时观察超调量与收敛速度的变化",
  },
];

const sliderProps = () => ({
  trackStyle: { height: 22, justifyContent: "center" as const },
  indicatorStyle: { height: 5, borderRadius: 999, backgroundColor: tokens.borderStrong },
  rangeStyle: { borderRadius: 999, backgroundImage: tokens.brandGradient },
  thumbStyle: {
    width: 16,
    height: 16,
    borderRadius: 999,
    backgroundColor: tokens.paper,
    borderWidth: 2,
    borderColor: tokens.mistBlue,
    boxShadow: tokens.lift,
  },
});

function SoftmaxExperiment(p: {
  dk: () => number;
  setDk: (v: number) => void;
  scaled: () => boolean;
  toggleScaled: () => void;
  large?: boolean;
}) {
  const compute = () => {
    const dk = p.dk();
    const scaled = p.scaled();
    const base = [1.35, 0.45, -0.3, -0.85];
    const factor = scaled ? 1.0 : Math.sqrt(dk) / 2.2;
    const logits = base.map((v) => v * factor);
    const maxL = Math.max(...logits);
    const exps = logits.map((v) => Math.exp(v - maxL));
    const sumE = exps.reduce((a, b) => a + b, 0);
    const probs = exps.map((v) => v / sumE);
    const maxP = Math.max(...probs);
    return { dk, scaled, probs, maxP, saturated: maxP > 0.88 };
  };

  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          borderRadius: 12,
          borderCurve: "continuous",
          backgroundColor: tokens.paperSubtle,
          borderWidth: 1,
          borderColor: tokens.borderSubtle,
          padding: 10,
          gap: 6,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <Text style={{ fontSize: 11.5, fontWeight: 550, color: tokens.secondary, ...tabularNums }}>
            {() => `d_k = ${p.dk()} · σ(Q·Kᵀ) ≈ ${p.scaled() ? "1.0" : Math.sqrt(p.dk()).toFixed(1)}`}
          </Text>
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              backgroundColor: compute().saturated ? tokens.blushSoft : tokens.mistBlueSoft,
            }}
          >
            <Text
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: compute().saturated ? tokens.blushText : tokens.mistBlueText,
              }}
            >
              {compute().saturated ? "梯度饱和警告" : "梯度健康"}
            </Text>
          </View>
        </View>
        <Canvas
          style={{ height: p.large ? 168 : 112 }}
          draw={(c, { width, height }) => {
            const { probs, maxP, saturated } = compute();
            const padX = 16;
            const baseY = height - 22;
            const barMaxH = Math.max(24, baseY - 22);
            const slotW = (width - padX * 2) / 4;
            const barW = Math.min(44, Math.max(22, slotW * 0.56));
            const labels = ["Token₁", "Token₂", "Token₃", "Token₄"];

            c.strokeStyle = token("chart-rule");
            c.lineWidth = 1;
            c.beginPath();
            c.moveTo(10, baseY);
            c.lineTo(width - 10, baseY);
            c.stroke();

            probs.forEach((prob, i) => {
              const cx = padX + slotW * (i + 0.5);
              const bh = Math.max(5, Math.round(prob * barMaxH));
              const x = cx - barW / 2;
              const y = baseY - bh;
              const fill = saturated && prob === maxP ? tokens.blushPink : i === 0 ? tokens.mistBlue : tokens.lavender;
              c.fillStyle = fill;
              c.globalAlpha = i === 0 ? 0.96 : 0.76;
              c.beginPath();
              c.roundRect(x, y, barW, bh, 7);
              c.fill();
              c.globalAlpha = 1;

              c.fillStyle = token("chart-label");
              c.font = "600 11px system-ui";
              c.textAlign = "center";
              c.fillText(`${Math.round(prob * 100)}%`, cx, y - 6);

              c.fillStyle = tokens.tertiary;
              c.font = "500 10.5px system-ui";
              c.fillText(labels[i], cx, baseY + 14);
            });
          }}
        />
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ fontSize: 11, color: tokens.secondary }}>向量维度 d_k</Text>
            <Text style={{ fontSize: 11.5, fontWeight: 600, color: tokens.ink, ...tabularNums }}>{p.dk()}</Text>
          </View>
          <Slider
            accessibilityLabel="向量维度 d_k"
            min={4}
            max={512}
            step={4}
            value={p.dk()}
            onChange={(e) => {
              if (typeof e.value === "number") p.setDk(e.value);
            }}
            {...sliderProps()}
          />
        </View>
        <View
          role="button"
          onPress={p.toggleScaled}
          style={{
            paddingHorizontal: 11,
            paddingVertical: 7,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: p.scaled() ? tokens.mistBlueText : tokens.borderStrong,
            backgroundColor: p.scaled() ? tokens.mistBlueText : tokens.paper,
          }}
          hoverStyle={{ opacity: 0.9 }}
        >
          <Text style={{ fontSize: 11.5, fontWeight: 600, color: p.scaled() ? tokens.paper : tokens.secondary }}>
            {p.scaled() ? "已除以 √d_k ✓" : "开启 ÷ √d_k"}
          </Text>
        </View>
      </View>
    </View>
  );
}

type MhaNode = "qkv" | "heads" | "concat";

const mhaInfo: Record<MhaNode, { label: string; title: string; desc: string }> = {
  qkv: {
    label: "Q K V",
    title: "线性投影 Q / K / V",
    desc: "将输入 X (d_model=512) 分别投影为 h=8 组低维矩阵 (d_k=64)，总参数量与单头一致。",
  },
  heads: {
    label: "并行多头",
    title: "并行多头子空间",
    desc: "Head 1 聚焦句法结构，Head 2 追踪代词指代，Head 3 关注长距离语义，彼此互不干扰。",
  },
  concat: {
    label: "Concat × W_O",
    title: "拼接与输出投影 W_O",
    desc: "将 8 个 64 维输出重新拼接回 512 维，再经 W_O 融合跨头信息。",
  },
};

function MhaFlowExperiment(p: { node: () => MhaNode; setNode: (n: MhaNode) => void; large?: boolean }) {
  const cur = () => mhaInfo[p.node()];
  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          borderRadius: 12,
          borderCurve: "continuous",
          backgroundColor: tokens.paperSubtle,
          borderWidth: 1,
          borderColor: tokens.borderSubtle,
          padding: 10,
        }}
      >
        <Canvas
          style={{ height: p.large ? 160 : 118 }}
          draw={(c, { width, height }) => {
            const active = p.node();
            const sx = width / 280;
            const sy = height / 124;
            c.scale(sx, sy);

            const drawCurve = (x1: number, y1: number, cx1: number, cy1: number, cx2: number, cy2: number, x2: number, y2: number, color: string) => {
              c.strokeStyle = color;
              c.lineWidth = 2;
              c.beginPath();
              c.moveTo(x1, y1);
              c.bezierCurveTo(cx1, cy1, cx2, cy2, x2, y2);
              c.stroke();
            };

            drawCurve(58, 62, 78, 62, 78, 28, 98, 28, active === "heads" ? tokens.mistBlue : token("chart-rule"));
            drawCurve(58, 62, 78, 62, 78, 62, 98, 62, active === "heads" ? tokens.lavender : token("chart-rule"));
            drawCurve(58, 62, 78, 62, 78, 96, 98, 96, active === "heads" ? tokens.blushPink : token("chart-rule"));
            drawCurve(182, 28, 202, 28, 202, 62, 222, 62, active === "concat" ? tokens.mistBlue : token("chart-rule"));
            drawCurve(182, 62, 202, 62, 202, 62, 222, 62, active === "concat" ? tokens.lavenderText : token("chart-rule"));
            drawCurve(182, 96, 202, 96, 202, 62, 222, 62, active === "concat" ? tokens.blushPink : token("chart-rule"));

            // QKV box
            c.fillStyle = active === "qkv" ? tokens.mistBlueText : tokens.paper;
            c.strokeStyle = tokens.mistBlue;
            c.lineWidth = 1.5;
            c.beginPath();
            c.roundRect(8, 42, 50, 40, 10);
            c.fill();
            c.stroke();
            c.fillStyle = active === "qkv" ? tokens.paper : tokens.ink;
            c.font = "600 10.5px system-ui";
            c.textAlign = "center";
            c.fillText("Q K V", 33, 60);
            c.fillStyle = active === "qkv" ? tokens.paperSubtle : tokens.tertiary;
            c.font = "500 8.5px system-ui";
            c.fillText("线性投影", 33, 73);

            // 3 Heads
            const heads: [number, string, string, string, string][] = [
              [14, "Head 1 · 句法", tokens.selected, tokens.mistBlue, tokens.mistBlueText],
              [49, "Head 2 · 指代", tokens.lavenderSoft, tokens.lavender, tokens.lavenderText],
              [84, "Head 3 · 语义", tokens.blushSoft, tokens.blushPink, tokens.blushText],
            ];
            for (const [y, label, fill, stroke, text] of heads) {
              c.fillStyle = active === "heads" ? fill : tokens.paper;
              c.strokeStyle = stroke;
              c.lineWidth = 1.3;
              c.beginPath();
              c.roundRect(98, y, 84, 26, 8);
              c.fill();
              c.stroke();
              c.fillStyle = text;
              c.font = "600 9.8px system-ui";
              c.fillText(label, 140, y + 16.5);
            }

            // Concat box
            c.fillStyle = active === "concat" ? tokens.lavenderText : tokens.paper;
            c.strokeStyle = tokens.lavender;
            c.lineWidth = 1.5;
            c.beginPath();
            c.roundRect(222, 42, 50, 40, 10);
            c.fill();
            c.stroke();
            c.fillStyle = active === "concat" ? tokens.paper : tokens.ink;
            c.font = "600 10px system-ui";
            c.fillText("Concat", 247, 60);
            c.fillStyle = active === "concat" ? tokens.paperSubtle : tokens.tertiary;
            c.font = "500 8.5px system-ui";
            c.fillText("× W_O", 247, 73);
          }}
        />
      </View>

      <View style={{ flexDirection: "row", gap: 6 }}>
        {(["qkv", "heads", "concat"] as const).map((k) => (
          <View
            role="button"
            onPress={() => p.setNode(k)}
            style={{
              flex: 1,
              alignItems: "center",
              paddingVertical: 6,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: p.node() === k ? tokens.mistBlueBorder : tokens.borderSubtle,
              backgroundColor: p.node() === k ? tokens.mistBlueSoft : tokens.paper,
            }}
            hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: p.node() === k ? 600 : 500,
                color: p.node() === k ? tokens.mistBlueText : tokens.secondary,
              }}
            >
              {mhaInfo[k].label}
            </Text>
          </View>
        ))}
      </View>

      <View
        style={{
          padding: 10,
          borderRadius: 12,
          borderCurve: "continuous",
          backgroundColor: tokens.mistBlueSoft,
          borderWidth: 1,
          borderColor: tokens.mistBlueBorder,
          gap: 3,
        }}
      >
        <Text style={{ fontSize: 12, fontWeight: 600, color: tokens.mistBlueText }}>{cur().title}</Text>
        <Text style={{ fontSize: 11.5, lineHeight: 18, color: tokens.secondary }}>{cur().desc}</Text>
      </View>
    </View>
  );
}

function DampingExperiment(p: { zeta: () => number; setZeta: (v: number) => void; large?: boolean }) {
  const regime = () =>
    p.zeta() < 0.7 ? "欠阻尼（有超调）" : p.zeta() <= 1.05 ? "临界/最佳阻尼" : "过阻尼（无超调较慢）";

  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          borderRadius: 12,
          borderCurve: "continuous",
          backgroundColor: tokens.paperSubtle,
          borderWidth: 1,
          borderColor: tokens.borderSubtle,
          padding: 10,
          gap: 6,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <Text style={{ fontSize: 11.5, fontWeight: 550, color: tokens.secondary, ...tabularNums }}>
            {() => `阻尼比 ζ = ${p.zeta().toFixed(2)}`}
          </Text>
          <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: tokens.lavenderSoft }}>
            <Text style={{ fontSize: 10.5, fontWeight: 600, color: tokens.lavenderText }}>{regime()}</Text>
          </View>
        </View>
        <Canvas
          style={{ height: p.large ? 162 : 110 }}
          draw={(c, { width, height }) => {
            const zeta = p.zeta();
            const padX = 14;
            const baseY = height - 16;
            const unitH = Math.max(36, height * 0.52);
            const targetY = baseY - unitH;

            c.strokeStyle = tokens.tertiary;
            c.lineWidth = 1;
            c.setLineDash([4, 4]);
            c.beginPath();
            c.moveTo(padX, targetY);
            c.lineTo(width - padX, targetY);
            c.stroke();
            c.setLineDash([]);

            c.strokeStyle = token("chart-rule");
            c.beginPath();
            c.moveTo(padX, baseY);
            c.lineTo(width - padX, baseY);
            c.stroke();

            const grad = c.createLinearGradient(padX, 0, width - padX, 0);
            grad.addColorStop(0, tokens.mistBlue);
            grad.addColorStop(1, tokens.lavender);
            c.strokeStyle = grad;
            c.lineWidth = 2.6;
            c.lineCap = "round";
            c.lineJoin = "round";
            c.beginPath();
            for (let i = 0; i <= 56; i++) {
              const t = (i / 56) * 10;
              let y = 1;
              if (zeta < 0.99) {
                const wd = Math.sqrt(1 - zeta * zeta);
                y = 1 - (Math.exp(-zeta * t) / wd) * Math.sin(wd * t + Math.acos(zeta));
              } else if (zeta > 1.01) {
                const r = Math.sqrt(zeta * zeta - 1);
                const s1 = -zeta + r;
                const s2 = -zeta - r;
                y = 1 + (s2 * Math.exp(s1 * t) - s1 * Math.exp(s2 * t)) / (s1 - s2);
              } else {
                y = 1 - Math.exp(-t) * (1 + t);
              }
              const px = padX + (i / 56) * (width - padX * 2);
              const py = baseY - y * unitH;
              if (i === 0) c.moveTo(px, py);
              else c.lineTo(px, py);
            }
            c.stroke();
          }}
        />
      </View>

      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={{ fontSize: 11, color: tokens.secondary }}>调节阻尼比 ζ</Text>
          <Text style={{ fontSize: 11.5, fontWeight: 600, color: tokens.ink, ...tabularNums }}>
            {() => p.zeta().toFixed(2)}
          </Text>
        </View>
        <Slider
          accessibilityLabel="调节阻尼比 ζ"
          min={0.1}
          max={1.6}
          step={0.05}
          value={p.zeta()}
          onChange={(e) => {
            if (typeof e.value === "number") p.setZeta(Math.round(e.value * 100) / 100);
          }}
          {...sliderProps()}
        />
      </View>
    </View>
  );
}

export function StudioVisualLab(p: {
  understood: () => Record<string, boolean>;
  toggleUnderstood: (id: string) => void;
}) {
  const dk = signal(128);
  const scaled = signal(false);
  const mhaNode = signal<MhaNode>("heads");
  const zeta = signal(0.35);
  const expanded = signal<VisualExperiment | undefined>(undefined);

  function renderBody(ex: VisualExperiment, large = false) {
    if (ex.kind === "softmax_scale") {
      return (
        <SoftmaxExperiment
          dk={dk}
          setDk={(v) => dk.set(v)}
          scaled={scaled}
          toggleScaled={() => scaled.set(!scaled())}
          large={large}
        />
      );
    }
    if (ex.kind === "mha_flow") {
      return <MhaFlowExperiment node={mhaNode} setNode={(n) => mhaNode.set(n)} large={large} />;
    }
    return <DampingExperiment zeta={zeta} setZeta={(v) => zeta.set(v)} large={large} />;
  }

  return (
    <View style={{ gap: 11 }}>
      <Each of={defaultVisualExperiments} key={(ex) => ex.id}>
        {(ex, idx) => (
          <View
            style={{
              padding: 13,
              borderRadius: 16,
              borderCurve: "continuous",
              backgroundColor: tokens.paper,
              borderWidth: 1,
              borderColor: tokens.mistBlueBorder,
              boxShadow: tokens.lift,
              gap: 10,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 9,
                  paddingVertical: 3,
                  borderRadius: 999,
                  backgroundImage: tokens.brandGradientSoft,
                }}
              >
                <Icon name="sliders-horizontal" size={12} color={tokens.lavenderText} />
                <Text style={{ fontSize: 11, fontWeight: 600, color: tokens.lavenderText, ...tabularNums }}>
                  {`#${idx() + 1} · ${ex().tag}`}
                </Text>
              </View>
              <View
                role="button"
                accessibilityLabel={"放大查看：" + ex().title}
                onPress={() => expanded.set(ex())}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 8,
                  alignItems: "center",
                  justifyContent: "center",
                }}
                hoverStyle={{ backgroundColor: tokens.mistBlueSoft }}
              >
                <Icon name="maximize-2" size={14} color={tokens.secondary} />
              </View>
            </View>
            <View style={{ gap: 3 }}>
              <Text style={{ fontSize: 13.5, fontWeight: 600, color: tokens.ink }}>{ex().title}</Text>
              <Text style={{ fontSize: 11.5, lineHeight: 17, color: tokens.secondary }}>{ex().subtitle}</Text>
            </View>
            {renderBody(ex(), false)}
            <View
              style={{
                paddingTop: 8,
                borderTopWidth: 1,
                borderColor: tokens.divider,
                flexDirection: "row",
                justifyContent: "flex-end",
              }}
            >
              <View
                role="button"
                onPress={() => p.toggleUnderstood(ex().id)}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 5,
                  borderRadius: 999,
                  backgroundColor: p.understood()[ex().id] ? tokens.mistBlueText : tokens.mistBlueSoft,
                }}
                hoverStyle={{ opacity: 0.9 }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: p.understood()[ex().id] ? tokens.paper : tokens.mistBlueText,
                  }}
                >
                  {p.understood()[ex().id] ? "已理解 ✓" : "标记已理解"}
                </Text>
              </View>
            </View>
          </View>
        )}
      </Each>

      <If when={!!expanded()}>
        <Overlay
          style={{
            position: "fixed",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            backgroundColor: tokens.scrim,
            backdropFilter: "blur(6px)",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
        >
          <View
            style={{
              ...glassStrongStyle(),
              width: "100%",
              maxWidth: 560,
              borderRadius: 22,
              padding: 20,
              gap: 14,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                <View
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    backgroundImage: tokens.brandGradient,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon name="sparkles" size={16} color={token("brand-on")} />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: 15, fontWeight: 650, color: tokens.ink }}>{expanded()?.title}</Text>
                  <Text style={{ fontSize: 11.5, color: tokens.secondary }}>
                    拖动参数或点击节点，直观理解底层机制
                  </Text>
                </View>
              </View>
              <View
                role="button"
                accessibilityLabel="关闭交互图解大图"
                onPress={() => expanded.set(undefined)}
                style={{ width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" }}
                hoverStyle={{ backgroundColor: tokens.divider }}
              >
                <Icon name="x" size={16} color={tokens.secondary} />
              </View>
            </View>
            <View
              style={{
                padding: 14,
                borderRadius: 16,
                borderCurve: "continuous",
                backgroundColor: tokens.paper,
                borderWidth: 1,
                borderColor: tokens.borderSubtle,
              }}
            >
              {expanded() ? renderBody(expanded()!, true) : null}
            </View>
          </View>
        </Overlay>
      </If>
    </View>
  );
}
