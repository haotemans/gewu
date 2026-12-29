import { token, Canvas, Image, Path2D, View } from "nsh";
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
        borderColor: tokens.borderSubtle,
        backgroundColor: token("brand-on"),
        boxShadow: tokens.lift,
        pointerEvents: "none",
      }}
    >
      <Image src={gewuIcon} fadeDuration={0} style={{ width: size, height: size, objectFit: "cover" }} />
    </View>
  );
}

// A small ink illustration for the library, drawn at the renderer's own scale.
export function OpenBook() {
  const ink = tokens.illustration;
  return (
    <Canvas style={{ width: 180, height: 98, pointerEvents: "none" }} draw={(c) => {
      const fill = (shape: string, color: string) => {
        c.fillStyle = color;
        c.fill(new Path2D(shape));
      };
      c.lineJoin = "round";
      c.lineCap = "round";
      c.fillStyle = ink.lineLight;
      for (let i=0; i<16; i++) for (let j=0; j<7; j++) {
        const x = 8+i*11, y = 15+j*11;
        if ((x-90)**2 / 7900 + (y-47)**2 / 1800 < 1) c.fillRect(x,y,1.6,1.6);
      }
      fill("M18 67 L86 48 L166 68 L99 92 Z",ink.lineLight);
      fill("M23 61 L81 40 L159 63 L102 85 Q97 89 91 86 L23 66 Z",ink.spine);
      fill("M23 61 L82 37 L159 59 L159 63 L101 82 Q97 86 91 83 Z",ink.cover);
      fill("M28 57 L82 34 L153 56 L153 60 L99 80 Q96 83 92 81 L28 62 Z",ink.edge);
      fill("M31 57 Q51 42 80 43 L131 22 L150 56 Q121 57 95 78 Z",ink.shade);
      fill("M31 56 L79 36 Q101 27 113 43 L95 78 Q70 60 31 56 Z",ink.page);
      fill("M33 54 L79 35 Q101 26 113 43 Q133 26 149 28 L95 78 Q72 59 33 54 Z",ink.line);
      fill("M33 52 L83 31 Q113 32 120 54 L95 77 Q72 57 33 52 Z",token("document"));
      fill("M95 77 Q97 51 77 34 L126 16 Q145 27 151 54 Q123 56 95 77 Z",ink.page);
      fill("M95 77 Q98 50 77 34 L126 16 Q117 26 123 40 Q122 57 95 77 Z",ink.shade);
      fill("M95 77 Q99 46 131 17 L151 54 Q126 52 95 77 Z",token("document"));
      c.strokeStyle = ink.line;
      c.lineWidth = 1;
      c.stroke(new Path2D("M31 52 L79 31 Q100 31 110 43 M95 77 Q101 43 131 17 L151 54 Q124 52 95 77 M95 77 Q71 57 31 52"));
      for (let i=0; i<5; i++) {
        const d=i*4;
        c.stroke(new Path2D("M"+(49+d*1.8)+" "+(49-d*0.7)+" q14 1 31 10"));
        c.stroke(new Path2D("M"+(109+d*1.1)+" "+(58-d*1.45)+" q13 -10 21 -12"));
      }
      fill("M118 62 L124 59 L132 71 L127 70 L124 75 Z",ink.ribbon);
      fill("M40 14 Q41 23 49 24 Q41 25 40 34 Q38 25 31 24 Q38 23 40 14 M151 9 Q152 15 157 16 Q152 17 151 23 Q150 17 145 16 Q150 15 151 9",ink.cover);
      fill("M63 9 Q64 14 68 15 Q64 16 63 21 Q62 16 58 15 Q62 14 63 9",ink.ribbon);
    }} />
  );
}
