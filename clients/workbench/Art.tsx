import { Canvas, Image, Path2D, View } from "nsh";
import gewuIcon from "./assets/gewu.png";
import { paths } from "./paths";
import { tokens } from "./theme";

export function Icon(p: { name: string; size?: number; color?: string }) {
  return (
    <Canvas
      style={{ width: p.size ?? 17, height: p.size ?? 17, pointerEvents: "none" }}
      draw={(c, { width }) => {
        c.scale(width / 24, width / 24);
        c.lineWidth = 1.85;
        c.lineCap = "round";
        c.lineJoin = "round";
        c.strokeStyle = p.color ?? tokens.secondary;
        c.stroke(new Path2D(paths[p.name] || ""));
      }}
    />
  );
}

export function Logo(p: { size?: number }) {
  const size = p.size ?? 26;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        borderCurve: "continuous",
        overflow: "hidden",
        borderWidth: 1,
        borderColor: "rgba(118, 134, 174, 0.20)",
        backgroundColor: "#FFFFFF",
        boxShadow: "0 1px 4px rgba(42, 58, 102, 0.10)",
        pointerEvents: "none",
      }}
    >
      <Image src={gewuIcon} fadeDuration={0} style={{ width: size, height: size, objectFit: "cover" }} />
    </View>
  );
}

export function Landscape() {
  return (
    <Canvas
      style={{ height: 132 }}
      draw={(c, { width, height }) => {
        const h = 192,
          scale = height / h,
          w = width / scale;
        c.scale(scale, scale);
        const g = c.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, "#EEF4FF");
        g.addColorStop(0.52, "#F3F0FF");
        g.addColorStop(1, "#FDF2F8");
        c.fillStyle = g;
        c.fillRect(0, 0, w, h);
        c.lineWidth = 0.7;
        c.strokeStyle = "#ffffffaa";
        c.beginPath();
        for (let i = 0; i < w; i += 28) {
          c.moveTo(i, 0);
          c.lineTo(i, h);
        }
        for (let i = 0; i < h; i += 28) {
          c.moveTo(0, i);
          c.lineTo(w, i);
        }
        c.stroke();
        function orb(x: number, y: number, r: number, color: string) {
          const p = c.createRadialGradient(x - r * 0.4, y - r * 0.5, 0, x, y, r);
          p.addColorStop(0, "#ffffff");
          p.addColorStop(0.75, color);
          p.addColorStop(1, "#ffffff00");
          c.fillStyle = p;
          c.beginPath();
          c.arc(x, y, r, 0, Math.PI * 2);
          c.fill();
        }
        orb(w * 0.74, 62, 42, "#9A86F266");
        orb(w * 0.20, 88, 22, "#5E8CF255");
        orb(w * 0.87, 38, 11, "#F6D673AA");
        c.strokeStyle = "#ffffffdd";
        c.lineWidth = 1.6;
        c.beginPath();
        c.ellipse(0.74 * w, 62, 66, 13, -0.34, 0, Math.PI * 2);
        c.stroke();
        c.font = "italic 32px Georgia";
        c.fillStyle = "#6F58D999";
        c.fillText("∫", w * 0.31, 60);
        c.fillText("π", w * 0.84, 110);
        c.font = "italic 20px Georgia";
        c.fillText("f (x)", w * 0.50, 46);
        for (const [x, y, r] of [
          [0.12, 48, 7],
          [0.44, 76, 4.5],
          [0.60, 58, 6.5],
          [0.91, 80, 4],
          [0.25, 33, 4],
        ]) {
          c.save();
          c.translate(w * x, y);
          c.scale(r, r);
          c.fillStyle = r > 6 ? "#F6D673" : "#9A86F2";
          c.fill(new Path2D("M0 -1Q0 0 1 0Q0 0 0 1Q0 0 -1 0Q0 0 0 -1"));
          c.restore();
        }
        for (let layer = 0; layer < 2; layer++) {
          const y = (u: number, v: number) =>
            126 +
            layer * 22 +
            v * 80 +
            (layer ? 34 : 44) * Math.sin(u * 7 + v * 3.4 + layer * 3.4) +
            13 * Math.cos(u * 11 - v * 4);
          const ink = c.createLinearGradient(0, 0, w, 0);
          ink.addColorStop(0, layer ? "#5E8CF2CC" : "#5E8CF288");
          ink.addColorStop(0.55, layer ? "#9A86F2CC" : "#9A86F299");
          ink.addColorStop(1, layer ? "#F3A6C0BB" : "#9A86F266");
          c.fillStyle = ink;
          c.beginPath();
          c.moveTo(0, h);
          for (let i = 0; i <= 100; i++) c.lineTo((w * i) / 100, y(i / 100, 0));
          c.lineTo(w, h);
          c.fill();
          c.strokeStyle = "#ffffff88";
          c.lineWidth = 0.7;
          c.beginPath();
          for (let j = 0; j < 20; j++)
            for (let i = 0; i <= 72; i++) {
              const x = (w * i) / 72,
                b = y(i / 72, j / 19);
              if (!i) c.moveTo(x, b);
              else c.lineTo(x, b);
            }
          c.stroke();
        }
      }}
    />
  );
}
