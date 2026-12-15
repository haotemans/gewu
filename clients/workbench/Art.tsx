import { Canvas, Path2D } from "nsh";
import { paths } from "./paths";
export function Icon(p: { name: string; size?: number; color?: string }) {
  return (
    <Canvas
      style={{ width: p.size ?? 19, height: p.size ?? 19, pointerEvents: "none" }}
      draw={(c, { width }) => {
        c.scale(width / 24, width / 24);
        c.lineWidth = 1.85;
        c.lineCap = "round";
        c.lineJoin = "round";
        c.strokeStyle = p.color ?? "#61687e";
        c.stroke(new Path2D(paths[p.name] || ""));
      }}
    />
  );
}
export function Logo() {
  return (
    <Canvas
      style={{ width: 34, height: 34, pointerEvents: "none" }}
      draw={(c, { width }) => {
        c.scale(width / 46, width / 46);
        c.lineJoin = "round";
        c.lineWidth = 2;
        function paint(path: string, color: string, edge?: string) {
          const p = new Path2D(path);
          c.fillStyle = color;
          c.fill(p);
          if (edge) {
            c.strokeStyle = edge;
            c.stroke(p);
          }
        }
        paint("M3 33V9Q13 4 23 11Q33 4 43 9V33Z", "#aecaff");
        paint(
          "M7 30Q3 24 10 20Q11 10 14 9L21 13Q25 12 27 13L33 9Q36 11 36 19Q44 24 37 31Z",
          "#fffbff",
          "#7879db",
        );
        paint("M12 18L14 12L18 15ZM29 15L32 12L34 18Z", "#ffb4d7");
        c.strokeStyle = "#544381";
        c.lineCap = "round";
        c.stroke(new Path2D("M15 23q2 -3 5 0M26 23q2 -3 5 0"));
        paint("M2 25Q12 23 23 30Q33 23 44 25L41 40Q32 38 23 44Q13 38 5 40Z", "#767dee", "#ffffff");
        paint("M22 30H24V43H22Z", "#b9bcff");
        paint("M12 25L17 26V34L14 32L12 33Z", "#ffd58c");
        paint("M39 1Q40 7 45 8Q40 9 39 15Q38 9 33 8Q38 7 39 1Z", "#ffc25b");
      }}
    />
  );
}
export function Landscape() {
  return (
    <Canvas
      style={{ height: 146 }}
      draw={(c, { width, height }) => {
        const h = 204,
          scale = height / h,
          w = width / scale;
        c.scale(scale, scale);
        const g = c.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, "#eaf3ff");
        g.addColorStop(0.49, "#f2f0ff");
        g.addColorStop(1, "#faefff");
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
        function planet(x: number, y: number, r: number, color: string) {
          const p = c.createRadialGradient(x - r * 0.45, y - r * 0.55, 0, x, y, r);
          p.addColorStop(0, "#ffffff");
          p.addColorStop(0.78, color);
          p.addColorStop(1, "#ffffff");
          c.fillStyle = p;
          c.beginPath();
          c.arc(x, y, r, 0, Math.PI * 2);
          c.fill();
        }
        planet(w * 0.73, 67, 38, "#c4baff");
        planet(w * 0.21, 93, 12, "#94bbff");
        planet(w * 0.88, 43, 6, "#ffcc89");
        c.strokeStyle = "#ffffff";
        c.lineWidth = 1.6;
        c.beginPath();
        c.ellipse(0.73 * w, 67, 68, 14, -0.36, 0, Math.PI * 2);
        c.stroke();
        c.font = "italic 34px Georgia";
        c.fillStyle = "#8785db";
        c.fillText("∫", w * 0.32, 63);
        c.fillText("π", w * 0.84, 116);
        c.font = "italic 22px Georgia";
        c.fillText("f (x)", w * 0.51, 48);
        for (const [x, y, r] of [
          [0.12, 50, 8],
          [0.44, 80, 5],
          [0.61, 62, 7],
          [0.91, 85, 4],
          [0.25, 35, 4],
        ]) {
          c.save();
          c.translate(w * x, y);
          c.scale(r, r);
          c.fillStyle = r > 6 ? "#ffbd56" : "#8b8cea";
          c.fill(new Path2D("M0 -1Q0 0 1 0Q0 0 0 1Q0 0 -1 0Q0 0 0 -1"));
          c.restore();
        }
        // Project two overlapping parametric surfaces, then trace their grid lines.
        for (let layer = 0; layer < 2; layer++) {
          const y = (u: number, v: number) =>
            132 +
            layer * 24 +
            v * 85 +
            (layer ? 36 : 46) * Math.sin(u * 7 + v * 3.4 + layer * 3.4) +
            14 * Math.cos(u * 11 - v * 4);
          const ink = c.createLinearGradient(0, 0, w, 0);
          ink.addColorStop(0, layer ? "#72acffd5" : "#8bbaffaa");
          ink.addColorStop(0.55, layer ? "#9a8ef7db" : "#9c9ffaba");
          ink.addColorStop(1, layer ? "#c3afffce" : "#b991ff8c");
          c.fillStyle = ink;
          c.beginPath();
          c.moveTo(0, h);
          for (let i = 0; i <= 100; i++) c.lineTo((w * i) / 100, y(i / 100, 0));
          c.lineTo(w, h);
          c.fill();
          c.strokeStyle = "#ffffff99";
          c.lineWidth = 0.75;
          c.beginPath();
          for (let j = 0; j < 24; j++)
            for (let i = 0; i <= 80; i++) {
              const x = (w * i) / 80,
                b = y(i / 80, j / 23);
              if (!i) c.moveTo(x, b);
              else c.lineTo(x, b);
            }
          for (let i = -9; i < 64; i++)
            for (let j = 0; j <= 24; j++) {
              const v = j / 24,
                u = i / 64 + 0.14 * v;
              if (!j) c.moveTo(w * u, y(u, v));
              else c.lineTo(w * u, y(u, v));
            }
          c.stroke();
        }
      }}
    />
  );
}
