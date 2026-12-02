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
export const graphicsSchema = z.object({
  /** The colour of the cards, labels and washes (a brand colour). */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(DEFAULT_GRAPHICS_COLOR),
  items: z.array(graphicSchema).max(GRAPHICS_MAX).default([]),
});
export type Graphics = z.infer<typeof graphicsSchema>;
export const graphicKinds: Record<Graphic["kind"], string> = { title: "Title card", step: "Step label", list: "List", term: "Key term" };
/** What a graphic says, in a line (lists of graphics, the assistant). */
export const graphicText = (g: Graphic) =>
  g.kind === "title" ? [g.text, g.accent].filter(Boolean).join(" ") : g.kind === "step" ? `${g.n} ${g.label}`.trim() : g.kind === "list" ? `${g.heading}: ${g.items.map((i) => i.text).join(", ")}` : [g.text, g.note].filter(Boolean).join(": ");

// Colours ------------------------------------------------------------------------------------------------------------
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
/** `a` mixed with `b` (0: all `a`, 1: all `b`). */
const mix = (a: string, b: string, share: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * share)); };
const WHITE = "#ffffff", BLACK = "#000000", ACCENT = "#ffb629";

// Drawing ------------------------------------------------------------------------------------------------------------
const FONT: CaptionFont = "sans";
const IN = 0.28, OUT = 0.22;
const upper = (text: string) => screenText(text).toLocaleUpperCase();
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
function fit(text: string, size: number, max: number, least = 18) {
  let s = size;
  while (s > least && textWidth(text, s, FONT) > max) s -= 1;
  return s;
}
/** `text` in at most `rows` lines no wider than `max`, at the largest size up to `size`. */
function block(text: string, size: number, max: number, rows: number, least = 20) {
  let s = size, lines = wrapLines(text, s, max, FONT);
  while (s > least && (lines.length > rows || lines.some((l) => textWidth(l, s, FONT) > max))) { s -= 1; lines = wrapLines(text, s, max, FONT); }
  return { size: s, lines: lines.slice(0, rows) };
}
type Draw = { W: number; H: number; u: number; color: string; dark: string; onColor: string };
const text = (d: Draw, layer: number, x: number, y: number, value: string, size: number, fill: string, anim: Keyframe[], shadow = true): CaptionItem[] => [
  ...(shadow ? [{ kind: "text" as const, layer: layer - 1, x, y: y + 3 * d.u, text: value, font: FONT, size, fill: BLACK, fillAlpha: 0.35, blur: 4 * d.u, anim }] : []),
  { kind: "text", layer, x, y, text: value, font: FONT, size, fill, anim },
];
/** An icon of the library, stroked like a pen about a twelfth of its size wide (nothing without an id). */
const sign = (d: Draw, layer: number, x: number, y: number, id: string, size: number, anim: Keyframe[], color = WHITE): CaptionItem[] =>
  (id ? [{ kind: "icon", layer, x, y, icon: id, size, color, width: Math.max(4 * d.u, size / 12), anim }] : []);
/** A card: a dark panel in the colour with a light edge. */
const card = (d: Draw, layer: number, x: number, y: number, w: number, h: number, radius: number, anim: Keyframe[], fill = d.dark, alpha = 0.86): CaptionItem[] => [
  { kind: "box", layer, x, y, w: w + 6 * d.u, h: h + 6 * d.u, radius: radius + 3 * d.u, color: WHITE, alpha: 0.4, anim },
  { kind: "box", layer: layer + 1, x, y, w, h, radius, color: fill, alpha, anim },
];
/** The footage washed in the colour, for a full-screen graphic. */
const wash = (d: Draw, from: number, to: number): CaptionItem => ({ kind: "box", layer: 0, x: d.W / 2, y: d.H / 2, w: d.W + 4, h: d.H + 4, radius: 0, color: d.dark, anim: appear(from, to, { alpha: 0.9 }) });

function titleItems(d: Draw, g: Extract<Graphic, { kind: "title" }>, from: number, to: number): CaptionItem[] {
  const max = d.W * 0.84, main = block(upper(g.text), 96 * d.u, max, 3, 44 * d.u), accent = g.accent ? block(upper(g.accent), main.size, max, 2, 40 * d.u) : null;
  const rows = [...main.lines.map((l) => ({ l, size: main.size, fill: WHITE })), ...(accent?.lines ?? []).map((l) => ({ l, size: accent!.size, fill: ACCENT }))];
  const art = g.icon ? 240 * d.u : 0;
  const lineHeight = main.size * 1.22, top = d.H * 0.43 + art * 0.45 - ((rows.length - 1) / 2) * lineHeight;
  const out: CaptionItem[] = [wash(d, from, to)];
  // Over the words: the icon, or a short rule in the colour.
  if (g.icon) out.push(...sign(d, 3, d.W / 2, top - lineHeight * 0.75 - art / 2, g.icon, art, appear(from, to, { pop: 0.6 })));
  else out.push({ kind: "box", layer: 2, x: d.W / 2, y: top - lineHeight * 0.95, w: 120 * d.u, h: 10 * d.u, radius: 5 * d.u, color: d.color, anim: appear(from, to, { pop: 0.4 }) });
  rows.forEach((r, i) => out.push(...text(d, 4, d.W / 2, top + i * lineHeight, r.l, r.size, r.fill, appear(Math.min(from + 0.08 * (i + 1), to - 0.3), to, { rise: 36 * d.u }))));
  return out;
}
function stepItems(d: Draw, g: Extract<Graphic, { kind: "step" }>, from: number, to: number): CaptionItem[] {
  const label = upper(g.label), size = 40 * d.u, h = 84 * d.u, badge = 60 * d.u, pad = 12 * d.u;
  const labelW = label ? textWidth(label, size, FONT) : 0, w = pad + badge + (label ? 14 * d.u + labelW + 22 * d.u : pad);
  const x = d.W / 2, y = d.H * 0.082, left = x - w / 2, anim = appear(from, to, { pop: 0.7 });
  return [
    { kind: "box", layer: 20, x, y: y + 4 * d.u, w, h, radius: h / 2, color: BLACK, alpha: 0.3, blur: 8 * d.u, anim },
    { kind: "box", layer: 21, x, y, w, h, radius: h / 2, color: d.color, anim },
    { kind: "box", layer: 22, x: left + pad + badge / 2, y, w: badge, h: badge, radius: badge / 2, color: WHITE, anim },
    { kind: "text", layer: 23, x: left + pad + badge / 2, y, text: String(g.n), font: FONT, size: 40 * d.u, fill: d.dark, anim },
    ...(label ? [{ kind: "text" as const, layer: 23, x: left + pad + badge + 14 * d.u + labelW / 2, y, text: label, font: FONT, size, fill: d.onColor, anim }] : []),
  ];
}
function listItems(d: Draw, g: Extract<Graphic, { kind: "list" }>, from: number, to: number, at: number[]): CaptionItem[] {
  const out: CaptionItem[] = [], n = g.items.length;
  if (g.full) {
    const head = block(upper(g.heading), 88 * d.u, d.W * 0.84, 2, 44 * d.u), rowH = 104 * d.u, gap = 22 * d.u, w = d.W * 0.8;
    const headY = d.H * 0.3, top = d.H * 0.4;
    out.push(wash(d, from, to));
    head.lines.forEach((l, i) => out.push(...text(d, 4, d.W / 2, headY + (i - (head.lines.length - 1)) * head.size * 1.2, l, head.size, WHITE, appear(from + 0.06, to, { rise: 30 * d.u }))));
    out.push(...sign(d, 3, d.W / 2, headY - (head.lines.length - 1) * head.size * 1.2 - head.size * 0.8 - 100 * d.u, g.icon, 170 * d.u, appear(from, to, { pop: 0.6 })));
    g.items.forEach((item, i) => {
      const y = top + i * (rowH + gap) + rowH / 2, anim = appear(at[i], to, { rise: 28 * d.u }), value = screenText(item.text), size = fit(value, 44 * d.u, w - 150 * d.u);
      const tw = textWidth(value, size, FONT), left = d.W / 2 - w / 2;
      out.push({ kind: "box", layer: 2, x: d.W / 2, y, w, h: rowH, radius: rowH / 2, color: WHITE, alpha: 0.14, anim });
      out.push({ kind: "box", layer: 3, x: left + 56 * d.u, y, w: 64 * d.u, h: 64 * d.u, radius: 32 * d.u, color: d.color, anim });
      if (item.icon) out.push(...sign(d, 4, left + 56 * d.u, y, item.icon, 40 * d.u, anim, d.onColor));
      else out.push({ kind: "text", layer: 4, x: left + 56 * d.u, y, text: String(i + 1), font: FONT, size: 32 * d.u, fill: d.onColor, anim });
      out.push({ kind: "text", layer: 4, x: left + 104 * d.u + tw / 2, y, text: value, font: FONT, size, fill: WHITE, anim });
    });
    return out;
  }
  // Beside the speaker, at the top: the heading on a card, its items branching off to the right.
  const cardW = 270 * d.u, cardX = d.W * 0.05 + cardW / 2, rowH = 92 * d.u, gap = 16 * d.u, rowsH = n * rowH + (n - 1) * gap;
  const cardH = Math.max(220 * d.u, Math.min(rowsH, 270 * d.u)), top = d.H * 0.135, cy = top + Math.max(cardH, rowsH) / 2;
  const busX = cardX + cardW / 2 + 34 * d.u, rowLeft = busX + 30 * d.u, rowW = d.W * 0.95 - rowLeft, line = 5 * d.u;
  const shown = appear(from, to, { pop: 0.8 });
  out.push(...card(d, 2, cardX, cy, cardW, cardH, 30 * d.u, shown));
  const head = block(upper(g.heading) || "•", (g.icon ? 38 : 46) * d.u, cardW - 36 * d.u, g.icon ? 2 : 3, 22 * d.u);
  const headY = cy + (g.icon ? 62 * d.u : 0);
  out.push(...sign(d, 5, cardX, cy - 46 * d.u, g.icon, 104 * d.u, shown));
  head.lines.forEach((l, i) => out.push({ kind: "text", layer: 5, x: cardX, y: headY + (i - (head.lines.length - 1) / 2) * head.size * 1.2, text: l, font: FONT, size: head.size, fill: WHITE, anim: shown }));
  g.items.forEach((item, i) => {
    const y = cy - rowsH / 2 + i * (rowH + gap) + rowH / 2, anim = appear(at[i], to, { slide: -26 * d.u });
    const value = screenText(item.text), size = fit(value, 42 * d.u, rowW - (item.icon ? 116 : 100) * d.u), tw = textWidth(value, size, FONT);
    // The branch (boxes by their centres): from the card to the bus with the first item, along the bus to this row,
    // then across to the row.
    const cardRight = cardX + cardW / 2;
    const lines: [number, number, number, number][] = [
      ...(i ? [] : [[(cardRight + busX) / 2, cy, busX - cardRight, line] as [number, number, number, number]]),
      [busX, (cy + y) / 2, line, Math.abs(y - cy) + line],
      [(busX + rowLeft) / 2, y, rowLeft - busX, line],
    ];
    for (const [lx, ly, lw, lh] of lines)
      out.push({ kind: "box", layer: 1, x: lx, y: ly, w: lw, h: lh, radius: line / 2, color: WHITE, alpha: 0.75, anim: appear(at[i], to) });
    out.push(...card(d, 2, rowLeft + rowW / 2, y, rowW, rowH, rowH / 2, anim));
    if (item.icon) out.push(...sign(d, 4, rowLeft + 48 * d.u, y, item.icon, 50 * d.u, anim));
    else out.push({ kind: "box", layer: 4, x: rowLeft + 42 * d.u, y, w: 32 * d.u, h: 32 * d.u, radius: 16 * d.u, color: d.color, anim });
    out.push({ kind: "text", layer: 5, x: rowLeft + (item.icon ? 90 : 76) * d.u + tw / 2, y, text: value, font: FONT, size, fill: WHITE, anim });
  });
  return out;
}
function termItems(d: Draw, g: Extract<Graphic, { kind: "term" }>, from: number, to: number): CaptionItem[] {
  const value = upper(g.text), note = screenText(g.note);
  if (g.full) {
    const size = fit(value, 230 * d.u, d.W * 0.84, 60 * d.u), noteBlock = note ? block(note, 50 * d.u, d.W * 0.8, 2, 26 * d.u) : null, y = d.H * 0.4;
    return [
      wash(d, from, to),
      ...(g.icon
        ? sign(d, 3, d.W / 2, y - size * 0.75 - 130 * d.u, g.icon, 210 * d.u, appear(from, to, { pop: 0.6 }))
        : [{ kind: "box" as const, layer: 2, x: d.W / 2, y: y - size * 0.85, w: 120 * d.u, h: 10 * d.u, radius: 5 * d.u, color: d.color, anim: appear(from, to, { pop: 0.4 }) }]),
      ...text(d, 4, d.W / 2, y, value, size, ACCENT, appear(from + 0.06, to, { pop: 0.8 })),
      ...(noteBlock?.lines ?? []).flatMap((l, i) => text(d, 4, d.W / 2, y + size * 0.78 + i * noteBlock!.size * 1.25, l, noteBlock!.size, WHITE, appear(Math.min(from + 0.2, to - 0.3), to, { rise: 24 * d.u }))),
    ];
  }
  // The icon sits at the card's left, the words centred in what is left of it.
  const art = g.icon ? 150 * d.u : 0;
  const w = d.W * 0.86, room = w - 80 * d.u - art, size = fit(value, 84 * d.u, room, 34 * d.u), noteSize = note ? fit(note, 38 * d.u, room, 22 * d.u) : 0;
  const h = Math.max(art ? 170 * d.u : 0, 56 * d.u + size * 1.15 + (note ? noteSize * 1.5 : 0)), y = d.H * 0.135 + h / 2, anim = appear(from, to, { rise: -30 * d.u });
  const textY = y - (note ? noteSize * 0.75 : 0), x = d.W / 2 + art / 2;
  return [
    ...card(d, 2, d.W / 2, y, w, h, 34 * d.u, anim),
    ...sign(d, 5, d.W / 2 - w / 2 + 40 * d.u + art / 2, y, g.icon, 100 * d.u, anim),
    { kind: "text", layer: 5, x, y: textY, text: value, font: FONT, size, fill: ACCENT, anim },
    ...(note ? [{ kind: "text" as const, layer: 5, x, y: textY + size * 0.62 + noteSize * 0.7, text: note, font: FONT, size: noteSize, fill: WHITE, anim }] : []),
  ];
}

/**
 * The graphics as items on the output's clock, each with its interval. `time` turns a moment of the source video
 * into the output's (null: not in this clip); a graphic that starts before the clip or ends after it is shown for
 * the part that is inside, and one left with less than half a second is dropped.
 */
export function graphicScenes(graphics: Graphics, W: number, H: number, time: (source: number) => number | null, duration: number): CaptionInterval[] {
  const d: Draw = { W, H, u: W / 1080, color: graphics.color, dark: mix(graphics.color, "#06110e", 0.72), onColor: readableOn(graphics.color) };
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
