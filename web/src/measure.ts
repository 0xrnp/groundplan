const sans = '"Geist Variable", system-ui, sans-serif';
const mono = '"Geist Mono Variable", ui-monospace, monospace';
const widths = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null = null;

/** Width of text on screen. Call only after the fonts have loaded. */
export function textWidth(text: string, size: number, weight = 400, face: "sans" | "mono" = "sans"): number {
  const font = `${weight} ${size}px ${face === "sans" ? sans : mono}`;
  const key = `${font} ${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    ctx ??= document.createElement("canvas").getContext("2d");
    if (!ctx) return text.length * size * 0.6;
    ctx.font = font;
    w = ctx.measureText(text).width;
    widths.set(key, w);
  }
  return w;
}

export const loadFonts = () =>
  Promise.all(['400 14px "Geist Variable"', '600 14px "Geist Variable"', '400 12px "Geist Mono Variable"'].map((f) => document.fonts.load(f))).catch(
    () => [],
  );
