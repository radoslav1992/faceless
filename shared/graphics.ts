import { z } from "zod";
import { textWidth, type CaptionFont } from "./caption-fonts";
import { readableOn } from "./captions";
import type { CaptionInterval, CaptionItem, Keyframe } from "./caption-scene";
import { screenText, wrapLines } from "./overlay";

// Explainer graphics over a talking video (a clip of the owner's video, shared/highlights.ts): what an editor adds by
// hand to make a talk easy to follow. A title card over the first words, a numbered label while a part of the talk
// runs, a diagram that builds up as its items are said, a key term shown large. They are planned from the transcript
// (server/graphics.ts) and can be changed by the owner; each is tied to the moment it is said, on the source video's
// clock, so trimming the clip or cutting its pauses keeps them in place.
//
// They are drawn with the captions' own items (shared/caption-scene.ts: boxes, text, keyframes), so the browser
// preview and the render show the same thing, under the captions.

export const GRAPHICS_MAX = 24, LIST_ITEMS_MAX = 4;
const seconds = z.number().min(0).max(36000);
/** A text of a graphic. One the owner emptied in the editor is no error: that graphic (or list item) is not drawn. */
const line = (max: number) => z.string().trim().max(max);
const span = { start: seconds, end: seconds };
/** An icon of the library (shared/icons.ts) by its id, or none. An id the library doesn't have draws nothing. */
const icon = z.string().trim().max(40).default("");
/** The title card: the hook in large letters over the footage washed in the colour, `accent` under it in the accent colour. */
const titleGraphic = z.object({ kind: z.literal("title"), ...span, text: line(80), accent: z.string().trim().max(60).default(""), icon });
/** A numbered label at the top while a part of the talk runs: "1 Step". */
const stepGraphic = z.object({ kind: z.literal("step"), ...span, n: z.number().int().min(1).max(9), label: z.string().trim().max(24).default("") });
/** A diagram: a heading and up to four items, each appearing when it is said (`at`). `full`: over the washed footage. */
const listGraphic = z.object({
  kind: z.literal("list"), ...span, heading: line(28), full: z.boolean().default(false), icon,
  items: z.array(z.object({ text: line(36), at: seconds, icon })).min(1).max(LIST_ITEMS_MAX),
});
/** One term shown large with a line under it: a number, a name, a definition. `full`: over the washed footage. */
const termGraphic = z.object({ kind: z.literal("term"), ...span, text: line(24), note: z.string().trim().max(48).default(""), full: z.boolean().default(false), icon });
export const graphicSchema = z.discriminatedUnion("kind", [titleGraphic, stepGraphic, listGraphic, termGraphic])
  .refine((g) => g.end - g.start >= 0.3, "A graphic stays on screen for a moment.");
export type Graphic = z.infer<typeof graphicSchema>;
export const DEFAULT_GRAPHICS_COLOR = "#12a37f";
/**
 * How the graphics look, to suit what the talk is about. Each style has its own letters, panels, colours and numbers;
 * the layout and the moments are the same in all of them.
 */
export const graphicStyles = ["modern", "classic", "bold", "minimal"] as const;
export type GraphicStyle = (typeof graphicStyles)[number];
export const graphicStyleInfo: Record<GraphicStyle, { name: string; note: string; suits: string }> = {
  modern: { name: "Modern", note: "Rounded cards in your colour, clean capitals", suits: "business, money, how-to, education, health, most explainers" },
  classic: { name: "Classic", note: "Serif italics and thin gold rules on dark brown", suits: "history, culture, art, literature, religion, biography, stories of the past" },
  bold: { name: "Bold", note: "Black panels and a loud yellow highlight", suits: "news, sport, motivation, hot takes, warnings, sales" },
  minimal: { name: "Minimal", note: "Plain white type, no panels", suits: "calm, wellness, luxury, design, tech products, personal reflection" },
};
/** Where the graphics beside the speaker sit: in the lower third (clear of the face), or at the top. */
export const graphicPositions = ["low", "top"] as const;
export type GraphicPosition = (typeof graphicPositions)[number];
export const graphicsSchema = z.object({
  /** The colour of the cards, labels and washes (a brand colour). Classic and Bold have their own; it tints them. */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(DEFAULT_GRAPHICS_COLOR),
  style: z.enum(graphicStyles).default("modern"),
  position: z.enum(graphicPositions).default("low"),
  items: z.array(graphicSchema).max(GRAPHICS_MAX).default([]),
});
export type Graphics = z.infer<typeof graphicsSchema>;
export const graphicKinds: Record<Graphic["kind"], string> = { title: "Title card", step: "Step label", list: "List", term: "Key term" };
/** What a graphic says, in a line (lists of graphics, the assistant). */
export const graphicText = (g: Graphic) =>
  g.kind === "title" ? [g.text, g.accent].filter(Boolean).join(" ") : g.kind === "step" ? `${g.n} ${g.label}`.trim() : g.kind === "list" ? `${g.heading}: ${g.items.map((i) => i.text).join(", ")}` : [g.text, g.note].filter(Boolean).join(": ");
/** The icons a clip's graphics show. */
export const graphicIcons = (graphics: Graphics): string[] =>
  [...new Set(graphics.items.flatMap((g) => (g.kind === "step" ? [] : g.kind === "list" ? [g.icon, ...g.items.map((i) => i.icon)] : [g.icon])).filter(Boolean))];

// Colours ------------------------------------------------------------------------------------------------------------
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
/** `a` mixed with `b` (0: all `a`, 1: all `b`). */
const mix = (a: string, b: string, share: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * share)); };
const WHITE = "#ffffff", BLACK = "#000000";

// Styles -------------------------------------------------------------------------------------------------------------
type Theme = {
  /** The letters of headings and terms, and of small print (list items, notes). */
  head: CaptionFont; body: CaptionFont;
  /** Headings and terms in capitals. */
  caps: boolean;
  ink: string;
  /** The words that carry the punch, and key terms. */
  accent: string;
  /** Accent words stand on a block of the accent colour, in `onMark`. */
  block: boolean;
  wash: { color: string; alpha: number };
  /** Cards (alpha 0: none, the words stand on the footage with a shadow); `round` 0–1 of a full rounding. */
  panel: { color: string; alpha: number; round: number; edge: string | null; edgeAlpha: number; edgeWidth: number };
  /** A full-screen list's rows. */
  row: { color: string; alpha: number };
  /** Rules, dots, badges; what stands on them. */
  mark: string; onMark: string;
  /** Numbers on a filled badge (else bare, in the accent colour). */
  badge: boolean;
  /** Step numbers as Roman numerals. */
  roman: boolean;
  /** The step label: a pill of this colour (null: none) and its letters. */
  chip: { fill: string | null; ink: string; badge: string | null; badgeInk: string };
  line: { color: string; alpha: number };
  icon: string;
  /** An icon's line, as a share of its size. */
  stroke: number;
  /** The short rule over a title or a term: width, height (in units), colour. */
  rule: [number, number, string];
};
function themeOf(style: GraphicStyle, color: string): Theme {
  if (style === "classic") {
    const gold = "#e0bb62", ivory = "#f4ead5", brown = mix("#21150a", color, 0.04);
    return {
      head: "serif", body: "serif", caps: false, ink: ivory, accent: gold, block: false, wash: { color: mix("#2a1a0c", color, 0.04), alpha: 0.93 },
      panel: { color: brown, alpha: 0.86, round: 0.18, edge: gold, edgeAlpha: 0.95, edgeWidth: 2 }, row: { color: gold, alpha: 0 },
      mark: gold, onMark: brown, badge: false, roman: true, chip: { fill: brown, ink: ivory, badge: null, badgeInk: gold },
      line: { color: gold, alpha: 0.85 }, icon: gold, stroke: 1 / 14, rule: [280, 3, gold],
    };
  }
  if (style === "bold") {
    const yellow = "#ffe14a", ink = "#0a0a0a";
    return {
      head: "sans", body: "sans", caps: true, ink: WHITE, accent: yellow, block: true, wash: { color: "#080808", alpha: 0.88 },
      panel: { color: ink, alpha: 0.94, round: 0, edge: null, edgeAlpha: 0, edgeWidth: 0 }, row: { color: WHITE, alpha: 0.1 },
      mark: yellow, onMark: ink, badge: true, roman: false, chip: { fill: yellow, ink, badge: ink, badgeInk: yellow },
      line: { color: yellow, alpha: 0.9 }, icon: yellow, stroke: 1 / 10, rule: [170, 14, yellow],
    };
  }
  if (style === "minimal") {
    const tint = mix(color, WHITE, 0.45);
    return {
      head: "sans", body: "regular", caps: false, ink: WHITE, accent: tint, block: false, wash: { color: BLACK, alpha: 0.62 },
      panel: { color: BLACK, alpha: 0, round: 0, edge: null, edgeAlpha: 0, edgeWidth: 0 }, row: { color: WHITE, alpha: 0 },
      mark: WHITE, onMark: BLACK, badge: false, roman: false, chip: { fill: null, ink: WHITE, badge: null, badgeInk: tint },
      line: { color: WHITE, alpha: 0.6 }, icon: WHITE, stroke: 1 / 16, rule: [90, 4, WHITE],
    };
  }
  const dark = mix(color, "#06110e", 0.72), on = readableOn(color);
  return {
    head: "sans", body: "sans", caps: true, ink: WHITE, accent: "#ffb629", block: false, wash: { color: dark, alpha: 0.9 },
    panel: { color: dark, alpha: 0.86, round: 1, edge: WHITE, edgeAlpha: 0.4, edgeWidth: 3 }, row: { color: WHITE, alpha: 0.14 },
    mark: color, onMark: on, badge: true, roman: false, chip: { fill: color, ink: on, badge: WHITE, badgeInk: dark },
    line: { color: WHITE, alpha: 0.75 }, icon: WHITE, stroke: 1 / 12, rule: [120, 10, color],
  };
}
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];

// Drawing ------------------------------------------------------------------------------------------------------------
const IN = 0.28, OUT = 0.22;
/** Fades in from `from` and out by `to`; `rise` px it comes up from, `pop` the scale it grows from. */
function appear(from: number, to: number, o: { rise?: number; slide?: number; pop?: number; alpha?: number } = {}): Keyframe[] {
  const a = o.alpha ?? 1, end = Math.max(from + 0.05, to - OUT), shown = Math.min(from + IN, end);
  return [
    { t: from, alpha: 0, dy: o.rise ?? 0, dx: o.slide ?? 0, scale: o.pop ?? 1 },
    { t: shown, alpha: a, dy: 0, dx: 0, scale: 1 },
    { t: end, alpha: a, dy: 0, dx: 0, scale: 1 },
    { t: Math.max(end + 0.01, to), alpha: 0, dy: 0, dx: 0, scale: 1 },
  ];
}
/** The largest size up to `size` at which `text` is at most `max` wide (never under `least`). */
function fit(text: string, size: number, max: number, font: CaptionFont, least = 18) {
  let s = size;
  while (s > least && textWidth(text, s, font) > max) s -= 1;
  return s;
}
/** `text` in at most `rows` lines no wider than `max`, at the largest size up to `size`. */
function block(text: string, size: number, max: number, rows: number, font: CaptionFont, least = 20) {
  let s = size, lines = wrapLines(text, s, max, font);
  while (s > least && (lines.length > rows || lines.some((l) => textWidth(l, s, font) > max))) { s -= 1; lines = wrapLines(text, s, max, font); }
  return { size: s, lines: lines.slice(0, rows) };
}
type Draw = { W: number; H: number; u: number; t: Theme; low: boolean };
/** A heading or a term as the style prints it: in capitals or as written. */
const loud = (d: Draw, value: string) => (d.t.caps ? screenText(value).toLocaleUpperCase() : screenText(value));
/** Words, with a soft shadow where they stand on the footage or its wash. */
const words = (d: Draw, layer: number, x: number, y: number, value: string, size: number, fill: string, anim: Keyframe[], font: CaptionFont = d.t.head, shadow = true): CaptionItem[] => [
  ...(shadow ? [{ kind: "text" as const, layer: layer - 1, x, y: y + 3 * d.u, text: value, font, size, fill: BLACK, fillAlpha: 0.4, blur: 4 * d.u, anim }] : []),
  { kind: "text", layer, x, y, text: value, font, size, fill, anim },
];
/** The words that carry the punch: in the accent colour, or (Bold) dark on a block of it. */
const punch = (d: Draw, layer: number, x: number, y: number, value: string, size: number, anim: Keyframe[], font: CaptionFont = d.t.head): CaptionItem[] => (d.t.block
  ? [
    { kind: "box", layer: layer - 1, x, y: y - size * 0.02, w: textWidth(value, size, font) + size * 0.5, h: size * 1.22, radius: 0, color: d.t.accent, anim },
    { kind: "text", layer, x, y, text: value, font, size, fill: d.t.onMark, anim },
  ]
  : words(d, layer, x, y, value, size, d.t.accent, anim, font));
/** An icon of the library, stroked like a pen (nothing without an id). */
const sign = (d: Draw, layer: number, x: number, y: number, id: string, size: number, anim: Keyframe[], color = d.t.icon): CaptionItem[] =>
  (id ? [{ kind: "icon", layer, x, y, icon: id, size, color, width: Math.max(3.5 * d.u, size * d.t.stroke), anim }] : []);
/** A card: the style's panel with its edge (nothing in a style without panels). `radius` is a full rounding's. */
const card = (d: Draw, layer: number, x: number, y: number, w: number, h: number, radius: number, anim: Keyframe[]): CaptionItem[] => {
  const p = d.t.panel, r = radius * p.round, e = p.edgeWidth * d.u;
  if (!p.alpha) return [];
  return [
    ...(p.edge ? [{ kind: "box" as const, layer, x, y, w: w + 2 * e, h: h + 2 * e, radius: r + e, color: p.edge, alpha: p.edgeAlpha, anim }] : []),
    { kind: "box", layer: layer + 1, x, y, w, h, radius: r, color: p.color, alpha: p.alpha, anim },
  ];
};
/** The footage washed dark, for a full-screen graphic. */
const wash = (d: Draw, from: number, to: number): CaptionItem => ({ kind: "box", layer: 0, x: d.W / 2, y: d.H / 2, w: d.W + 4, h: d.H + 4, radius: 0, color: d.t.wash.color, anim: appear(from, to, { alpha: d.t.wash.alpha }) });
/** The short rule over a title or a term. */
const rule = (d: Draw, y: number, anim: Keyframe[]): CaptionItem => {
  const [w, h, color] = d.t.rule;
  return { kind: "box", layer: 2, x: d.W / 2, y, w: w * d.u, h: h * d.u, radius: d.t.panel.round ? (h * d.u) / 2 : 0, color, anim };
};
/** Words on a card need no shadow; in a style without cards they stand on the footage. */
const onCard = (d: Draw) => !d.t.panel.alpha;

function titleItems(d: Draw, g: Extract<Graphic, { kind: "title" }>, from: number, to: number): CaptionItem[] {
  const t = d.t, max = d.W * 0.84, big = (t.head === "serif" ? 104 : 96) * d.u;
  const main = block(loud(d, g.text), big, max, 3, t.head, 44 * d.u), accent = g.accent ? block(loud(d, g.accent), main.size, max, 2, t.head, 40 * d.u) : null;
  const rows = [...main.lines.map((l) => ({ l, size: main.size, punch: false })), ...(accent?.lines ?? []).map((l) => ({ l, size: accent!.size, punch: true }))];
  const art = g.icon ? 240 * d.u : 0;
  const lineHeight = main.size * (t.block ? 1.32 : 1.22), top = d.H * 0.43 + art * 0.45 - ((rows.length - 1) / 2) * lineHeight;
  const out: CaptionItem[] = [wash(d, from, to)];
  // Over the words: the icon, or the style's short rule.
  if (g.icon) out.push(...sign(d, 3, d.W / 2, top - lineHeight * 0.75 - art / 2, g.icon, art, appear(from, to, { pop: 0.6 })));
  else out.push(rule(d, top - lineHeight * 0.95, appear(from, to, { pop: 0.4 })));
  rows.forEach((r, i) => {
    const anim = appear(Math.min(from + 0.08 * (i + 1), to - 0.3), to, { rise: 36 * d.u });
    out.push(...(r.punch ? punch(d, 5, d.W / 2, top + i * lineHeight, r.l, r.size, anim) : words(d, 5, d.W / 2, top + i * lineHeight, r.l, r.size, t.ink, anim)));
  });
  // Classic closes the card with a second rule under the words.
  if (t.roman) out.push(rule(d, top + (rows.length - 1) * lineHeight + lineHeight * 0.85, appear(from, to, { pop: 0.4 })));
  return out;
}
function stepItems(d: Draw, g: Extract<Graphic, { kind: "step" }>, from: number, to: number): CaptionItem[] {
  const t = d.t, c = t.chip, label = loud(d, g.label), number = t.roman ? ROMAN[g.n - 1] : String(g.n);
  const size = 40 * d.u, h = 84 * d.u, pad = (c.badge ? 12 : 30) * d.u, numberSize = (c.badge ? 40 : 46) * d.u;
  const slot = c.badge ? 60 * d.u : textWidth(number, numberSize, t.head), labelW = label ? textWidth(label, size, t.body) : 0, gap = (c.badge ? 14 : 18) * d.u;
  const w = pad + slot + (label ? gap + labelW + (c.badge ? 22 * d.u : pad) : pad);
  const x = d.W / 2, y = d.H * 0.082, left = x - w / 2, anim = appear(from, to, { pop: 0.7 }), r = t.panel.round ? h / 2 : t.roman ? 8 * d.u : 0, bare = !c.fill;
  const e = t.panel.edge && t.roman ? t.panel.edgeWidth * d.u : 0;
  return [
    ...(c.fill ? [
      { kind: "box" as const, layer: 20, x, y: y + 4 * d.u, w, h, radius: r, color: BLACK, alpha: 0.3, blur: 8 * d.u, anim },
      ...(e ? [{ kind: "box" as const, layer: 20, x, y, w: w + 2 * e, h: h + 2 * e, radius: r + e, color: t.panel.edge!, alpha: t.panel.edgeAlpha, anim }] : []),
      { kind: "box" as const, layer: 21, x, y, w, h, radius: r, color: c.fill, anim },
    ] : [{ kind: "box" as const, layer: 21, x, y: y + h * 0.42, w, h: 4 * d.u, radius: 0, color: t.mark, alpha: 0.9, anim }]),
    ...(c.badge ? [{ kind: "box" as const, layer: 22, x: left + pad + slot / 2, y, w: slot, h: slot, radius: t.panel.round ? slot / 2 : 0, color: c.badge, anim }] : []),
    ...words(d, 24, left + pad + slot / 2, y, number, numberSize, c.badgeInk, anim, t.head, bare),
    ...(label ? words(d, 24, left + pad + slot + gap + labelW / 2, y, label, size, c.ink, anim, t.body, bare) : []),
  ];
}
function listItems(d: Draw, g: Extract<Graphic, { kind: "list" }>, from: number, to: number, at: number[]): CaptionItem[] {
  const t = d.t, out: CaptionItem[] = [], n = g.items.length, bare = onCard(d);
  if (g.full) {
    const head = block(loud(d, g.heading), 88 * d.u, d.W * 0.84, 2, t.head, 44 * d.u), rowH = 104 * d.u, gap = 22 * d.u, w = d.W * 0.8;
    const headY = d.H * 0.3, top = d.H * 0.4;
    out.push(wash(d, from, to));
    head.lines.forEach((l, i) => out.push(...words(d, 5, d.W / 2, headY + (i - (head.lines.length - 1)) * head.size * 1.2, l, head.size, t.ink, appear(from + 0.06, to, { rise: 30 * d.u }))));
    out.push(...sign(d, 3, d.W / 2, headY - (head.lines.length - 1) * head.size * 1.2 - head.size * 0.8 - 100 * d.u, g.icon, 170 * d.u, appear(from, to, { pop: 0.6 })));
    g.items.forEach((item, i) => {
      const y = top + i * (rowH + gap) + rowH / 2, anim = appear(at[i], to, { rise: 28 * d.u }), value = screenText(item.text), size = fit(value, 44 * d.u, w - 150 * d.u, t.body);
      const tw = textWidth(value, size, t.body), left = d.W / 2 - w / 2, mark = t.badge ? t.onMark : t.accent;
      if (t.row.alpha) out.push({ kind: "box", layer: 2, x: d.W / 2, y, w, h: rowH, radius: (rowH / 2) * t.panel.round, color: t.row.color, alpha: t.row.alpha, anim });
      // A style without rows rules them off with a thin line.
      else out.push({ kind: "box", layer: 2, x: d.W / 2, y: y + rowH / 2 + gap / 2, w, h: 2 * d.u, radius: 0, color: t.mark, alpha: 0.45, anim });
      if (t.badge) out.push({ kind: "box", layer: 3, x: left + 56 * d.u, y, w: 64 * d.u, h: 64 * d.u, radius: 32 * d.u * t.panel.round, color: t.mark, anim });
      if (item.icon) out.push(...sign(d, 4, left + 56 * d.u, y, item.icon, (t.badge ? 40 : 54) * d.u, anim, mark));
      else out.push({ kind: "text", layer: 4, x: left + 56 * d.u, y, text: t.roman ? ROMAN[i] : String(i + 1), font: t.head, size: (t.badge ? 32 : 44) * d.u, fill: mark, anim });
      out.push({ kind: "text", layer: 4, x: left + 104 * d.u + tw / 2, y, text: value, font: t.body, size, fill: t.ink, anim });
    });
    return out;
  }
  // Beside the speaker: the heading on a card, its items branching off to the right. In the lower third it ends above
  // the captions; at the top it starts under the step label.
  const cardW = 270 * d.u, cardX = d.W * 0.05 + cardW / 2, rowH = 92 * d.u, gap = 16 * d.u, rowsH = n * rowH + (n - 1) * gap;
  const cardH = Math.max(220 * d.u, Math.min(rowsH, 270 * d.u)), tall = Math.max(cardH, rowsH), cy = d.low ? d.H * 0.715 - tall / 2 : d.H * 0.135 + tall / 2;
  const busX = cardX + cardW / 2 + 34 * d.u, rowLeft = busX + 30 * d.u, rowW = d.W * 0.95 - rowLeft, line = (t.roman ? 3 : 5) * d.u;
  const shown = appear(from, to, { pop: 0.8 });
  out.push(...card(d, 2, cardX, cy, cardW, cardH, 30 * d.u, shown));
  const head = block(loud(d, g.heading) || "•", (g.icon ? 38 : 46) * d.u, cardW - 36 * d.u, g.icon ? 2 : 3, t.head, 22 * d.u);
  const headY = cy + (g.icon ? 62 * d.u : 0);
  out.push(...sign(d, 5, cardX, cy - 46 * d.u, g.icon, 104 * d.u, shown));
  head.lines.forEach((l, i) => out.push(...words(d, 6, cardX, headY + (i - (head.lines.length - 1) / 2) * head.size * 1.2, l, head.size, t.ink, shown, t.head, bare)));
  g.items.forEach((item, i) => {
    const y = cy - rowsH / 2 + i * (rowH + gap) + rowH / 2, anim = appear(at[i], to, { slide: -26 * d.u });
    const value = screenText(item.text), size = fit(value, 42 * d.u, rowW - (item.icon ? 116 : 100) * d.u, t.body), tw = textWidth(value, size, t.body);
    // The branch (boxes by their centres): from the card to the bus with the first item, along the bus to this row,
    // then across to the row.
    const cardRight = cardX + cardW / 2;
    const lines: [number, number, number, number][] = [
      ...(i ? [] : [[(cardRight + busX) / 2, cy, busX - cardRight, line] as [number, number, number, number]]),
      [busX, (cy + y) / 2, line, Math.abs(y - cy) + line],
      [(busX + rowLeft) / 2, y, rowLeft - busX, line],
    ];
    for (const [lx, ly, lw, lh] of lines)
      out.push({ kind: "box", layer: 1, x: lx, y: ly, w: lw, h: lh, radius: line / 2, color: t.line.color, alpha: t.line.alpha, anim: appear(at[i], to) });
    out.push(...card(d, 2, rowLeft + rowW / 2, y, rowW, rowH, rowH / 2, anim));
    if (item.icon) out.push(...sign(d, 4, rowLeft + 48 * d.u, y, item.icon, 50 * d.u, anim));
    else out.push({ kind: "box", layer: 4, x: rowLeft + 42 * d.u, y, w: 32 * d.u, h: 32 * d.u, radius: 16 * d.u * (t.block ? 0 : 1), color: t.mark, anim });
    out.push(...words(d, 6, rowLeft + (item.icon ? 90 : 76) * d.u + tw / 2, y, value, size, t.ink, anim, t.body, bare));
  });
  return out;
}
function termItems(d: Draw, g: Extract<Graphic, { kind: "term" }>, from: number, to: number): CaptionItem[] {
  const t = d.t, value = loud(d, g.text), note = screenText(g.note), bare = onCard(d);
  if (g.full) {
    const size = fit(value, 230 * d.u, d.W * 0.84, t.head, 60 * d.u), noteBlock = note ? block(note, 50 * d.u, d.W * 0.8, 2, t.body, 26 * d.u) : null, y = d.H * 0.4;
    return [
      wash(d, from, to),
      ...(g.icon ? sign(d, 3, d.W / 2, y - size * 0.75 - 130 * d.u, g.icon, 210 * d.u, appear(from, to, { pop: 0.6 })) : [rule(d, y - size * 0.85, appear(from, to, { pop: 0.4 }))]),
      ...punch(d, 5, d.W / 2, y, value, size, appear(from + 0.06, to, { pop: 0.8 })),
      ...(noteBlock?.lines ?? []).flatMap((l, i) => words(d, 5, d.W / 2, y + size * 0.82 + i * noteBlock!.size * 1.25, l, noteBlock!.size, t.ink, appear(Math.min(from + 0.2, to - 0.3), to, { rise: 24 * d.u }), t.body)),
    ];
  }
  // The icon sits at the card's left, the words centred in what is left of it. In the lower third the card ends above
  // the captions; at the top it starts under the step label.
  const art = g.icon ? 150 * d.u : 0;
  const w = d.W * 0.86, room = w - 80 * d.u - art, size = fit(value, 84 * d.u, room, t.head, 34 * d.u), noteSize = note ? fit(note, 38 * d.u, room, t.body, 22 * d.u) : 0;
  const h = Math.max(art ? 170 * d.u : 0, 56 * d.u + size * 1.15 + (note ? noteSize * 1.5 : 0)), y = d.low ? d.H * 0.715 - h / 2 : d.H * 0.135 + h / 2;
  const anim = appear(from, to, { rise: (d.low ? 30 : -30) * d.u }), textY = y - (note ? noteSize * 0.75 : 0), x = d.W / 2 + art / 2;
  return [
    ...card(d, 2, d.W / 2, y, w, h, 34 * d.u, anim),
    ...sign(d, 5, d.W / 2 - w / 2 + 40 * d.u + art / 2, y, g.icon, 100 * d.u, anim),
    ...words(d, 6, x, textY, value, size, t.accent, anim, t.head, bare),
    ...(note ? words(d, 6, x, textY + size * 0.62 + noteSize * 0.7, note, noteSize, t.ink, anim, t.body, bare) : []),
  ];
}

/**
 * The graphics as items on the output's clock, each with its interval. `time` turns a moment of the source video
 * into the output's (null: not in this clip); a graphic that starts before the clip or ends after it is shown for
 * the part that is inside, and one left with less than half a second is dropped.
 */
export function graphicScenes(graphics: Graphics, W: number, H: number, time: (source: number) => number | null, duration: number): CaptionInterval[] {
  const d: Draw = { W, H, u: W / 1080, t: themeOf(graphics.style, graphics.color), low: graphics.position !== "top" };
  const out: CaptionInterval[] = [];
  for (const given of graphics.items) {
    // Without its words there is nothing to show.
    const g = given.kind === "list" ? { ...given, items: given.items.filter((i) => i.text.trim()) } : given;
    if (g.kind === "list" ? !g.items.length : g.kind === "step" ? false : !g.text.trim()) continue;
    const a = time(g.start) ?? (time(g.end) !== null ? 0 : null), b = time(g.end) ?? (time(g.start) !== null ? duration : null);
    if (a === null || b === null) continue;
    const from = Math.max(0, a), to = Math.min(duration, b);
    if (to - from < 0.5) continue;
    const items = g.kind === "title" ? titleItems(d, g, from, to) : g.kind === "step" ? stepItems(d, g, from, to)
      : g.kind === "list" ? listItems(d, g, from, to, g.items.map((i) => Math.min(Math.max(from, time(i.at) ?? from), to - 0.4)))
        : termItems(d, g, from, to);
    out.push({ start: from, end: to, items });
  }
  return out;
}
/** Whether a full-screen graphic covers the picture at `t` (the cover is taken where none does). */
export const coveredAt = (graphics: Graphics, t: number, time: (source: number) => number | null) =>
  graphics.items.some((g) => (g.kind === "title" || ((g.kind === "list" || g.kind === "term") && g.full)) && (time(g.start) ?? 0) <= t && t < (time(g.end) ?? 0));
