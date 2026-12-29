// NSH Image decodes self-contained SVG with resvg on desktop. Generate only
// local shapes and numeric coordinates. Never embed document XML or URLs.
export function vectorImage(width: number, height: number, drawing: string) {
  // Desktop renders SVG at 4x the intrinsic size. Bound that allocation
  // independently of zoom and oversized, partially off-slide shapes.
  const scale = Math.min(1, 448/Math.max(width,height));
  const dim = (n: number) => Math.max(1, Math.round(n*scale));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${dim(width)}" height="${dim(height)}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" fill="none" stroke-linejoin="round" stroke-linecap="round">${drawing}</svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

export function paint(color?: string) {
  return color && /^(?:#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})|rgba?\([\d. ,%]+\))$/i.test(color) ? color : "none";
}
