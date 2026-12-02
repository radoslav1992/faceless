// An SVG file as an icon of the explainer graphics' library (shared/icons.ts): plain path data on a 24-unit grid,
// either strokes (a line icon) or filled shapes (a solid icon), in one colour. The built-in library is made with it
// (scripts/build-icons.mjs) and so are the icons an administrator uploads (server/graphic-icons.ts). Only geometry
// is read: paths, lines, circles, ellipses, rectangles, polylines and polygons, with their transforms. Colours,
// gradients, text, images, scripts and everything else in the file are left out, so what is stored is numbers.
//
// Self-contained on purpose (no imports): the build script loads this file as it is.

export type IconMode = "stroke" | "fill";
export type IconShape = { d: string; mode: IconMode };
/** The longest path data an icon may have: a drawing with more in it is an illustration, not an icon. */
export const ICON_PATH_MAX = 12000;
/** The largest SVG file read. */
export const SVG_MAX = 300000;

type Point = [number, number];
/** A line to a point, or a cubic curve: two control points and its end. */
type Segment = Point | [number, number, number, number, number, number];
type Subpath = { start: Point; segments: Segment[]; closed: boolean };
/** x' = a·x + c·y + e, y' = b·x + d·y + f */
type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, [x, y]: Point): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// Path data -----------------------------------------------------------------------------------------------------------
/** Path data as commands with their numbers; an arc's two flags may be written without separators. */
function commands(d: string) {
  const out: { letter: string; args: number[] }[] = [];
  let i = 0;
  const number = () => {
    const m = /^[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(d.slice(i, i + 64));
    if (!m) return null;
    i += m[0].length;
    return Number(m[1]);
  };
  const flag = () => {
    const m = /^[\s,]*([01])/.exec(d.slice(i, i + 16));
    if (!m) return null;
    i += m[0].length;
    return Number(m[1]);
  };
  const counts: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  for (;;) {
    const m = /^[\s,]*([MmLlHhVvCcSsQqTtAaZz])/.exec(d.slice(i, i + 16));
    if (!m) break;
    i += m[0].length;
    const letter = m[1], upper = letter.toUpperCase(), count = counts[upper];
    if (!count) { out.push({ letter, args: [] }); continue; }
    let first = true;
    for (;;) {
      const args: number[] = [];
      for (let k = 0; k < count; k++) {
        const v = upper === "A" && (k === 3 || k === 4) ? flag() : number();
        if (v === null) break;
        args.push(v);
      }
      if (args.length < count) break;
      // After a move, further pairs are lines.
      out.push({ letter: first || upper !== "M" ? letter : letter === "M" ? "L" : "l", args });
      first = false;
      if (!/^[\s,]*[+\-.\d]/.test(d.slice(i, i + 16))) break;
    }
  }
  return out;
}
/** An elliptical arc from (x1, y1) to (x2, y2) as cubic curves. */
function arc(x1: number, y1: number, rx: number, ry: number, angle: number, large: number, sweep: number, x2: number, y2: number): Segment[] {
  if (!rx || !ry || (x1 === x2 && y1 === y2)) return [[x2, y2]];
  const phi = (angle * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, xp = cos * dx + sin * dy, yp = -sin * dx + cos * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
  const num = Math.max(0, rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp), den = rx * rx * yp * yp + ry * ry * xp * xp;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(den ? num / den : 0), cxp = (k * rx * yp) / ry, cyp = (-k * ry * xp) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const between = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = between(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = between((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const parts = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9)), step = dt / parts, t = (4 / 3) * Math.tan(step / 4), out: Segment[] = [];
  const point = (a: number): Point => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  const tangent = (a: number): Point => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  for (let n = 0; n < parts; n++) {
    const a = t1 + n * step, b = a + step, [ax, ay] = point(a), [bx, by] = point(b), [tax, tay] = tangent(a), [tbx, tby] = tangent(b);
    out.push([ax + t * tax, ay + t * tay, bx - t * tbx, by - t * tby, n === parts - 1 ? x2 : bx, n === parts - 1 ? y2 : by]);
  }
  return out;
}
/** Path data as subpaths of absolute lines and cubic curves. */
function subpaths(d: string): Subpath[] {
  const out: Subpath[] = [];
  let x = 0, y = 0, sx = 0, sy = 0, px: number | null = null, py: number | null = null, last = "";
  const current = () => {
    if (!out.length || out.at(-1)!.closed) out.push({ start: [x, y], segments: [], closed: false });
    return out.at(-1)!;
  };
  for (const { letter, args } of commands(d)) {
    const rel = letter !== letter.toUpperCase(), c = letter.toUpperCase(), ox = rel ? x : 0, oy = rel ? y : 0;
    if (c === "M") { x = args[0] + ox; y = args[1] + oy; sx = x; sy = y; out.push({ start: [x, y], segments: [], closed: false }); }
    else if (c === "L") { x = args[0] + ox; y = args[1] + oy; current().segments.push([x, y]); }
    else if (c === "H") { x = args[0] + ox; current().segments.push([x, y]); }
    else if (c === "V") { y = args[0] + oy; current().segments.push([x, y]); }
    else if (c === "Z") {
      const s = current();
      if (x !== sx || y !== sy) s.segments.push([sx, sy]);
      s.closed = true; x = sx; y = sy;
    } else if (c === "C" || c === "S") {
      let c1x: number, c1y: number, rest: number[];
      if (c === "C") { c1x = args[0] + ox; c1y = args[1] + oy; rest = args.slice(2); }
      else { c1x = "CS".includes(last) && px !== null ? 2 * x - px : x; c1y = "CS".includes(last) && py !== null ? 2 * y - py : y; rest = args; }
      const c2x = rest[0] + ox, c2y = rest[1] + oy, ex = rest[2] + ox, ey = rest[3] + oy;
      current().segments.push([c1x, c1y, c2x, c2y, ex, ey]);
      px = c2x; py = c2y; x = ex; y = ey;
    } else if (c === "Q" || c === "T") {
      let qx: number, qy: number, rest: number[];
      if (c === "Q") { qx = args[0] + ox; qy = args[1] + oy; rest = args.slice(2); }
      else { qx = "QT".includes(last) && px !== null ? 2 * x - px : x; qy = "QT".includes(last) && py !== null ? 2 * y - py : y; rest = args; }
      const ex = rest[0] + ox, ey = rest[1] + oy;
      current().segments.push([x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey]);
      px = qx; py = qy; x = ex; y = ey;
    } else if (c === "A") {
      const ex = args[5] + ox, ey = args[6] + oy;
      current().segments.push(...arc(x, y, args[0], args[1], args[2], args[3], args[4], ex, ey));
      x = ex; y = ey;
    }
    if (!"CSQT".includes(c)) { px = null; py = null; }
    last = c;
  }
  return out.filter((s) => s.segments.length);
}

// Shapes --------------------------------------------------------------------------------------------------------------
type Attributes = Record<string, string>;
const n = (v: string | undefined, fallback = 0) => { const x = parseFloat(v ?? ""); return Number.isFinite(x) ? x : fallback; };
/** One shape as path data, or nothing for an element that draws no geometry. */
function shapeData(tag: string, a: Attributes): string | null {
  if (tag === "path") return a.d || null;
  if (tag === "line") return `M${n(a.x1)} ${n(a.y1)}L${n(a.x2)} ${n(a.y2)}`;
  if (tag === "polyline" || tag === "polygon") {
    const p = (a.points || "").trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
    if (p.length < 4) return null;
    let d = `M${p[0]} ${p[1]}`;
    for (let i = 2; i + 1 < p.length; i += 2) d += `L${p[i]} ${p[i + 1]}`;
    return tag === "polygon" ? `${d}Z` : d;
  }
  if (tag === "circle" || tag === "ellipse") {
    const cx = n(a.cx), cy = n(a.cy), rx = n(tag === "circle" ? a.r : a.rx), ry = n(tag === "circle" ? a.r : a.ry);
    if (rx <= 0 || ry <= 0) return null;
    return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
  }
  if (tag === "rect") {
    const x = n(a.x), y = n(a.y), w = n(a.width), h = n(a.height);
    if (w <= 0 || h <= 0) return null;
    const rx = Math.min(n(a.rx ?? a.ry), w / 2), ry = Math.min(n(a.ry ?? a.rx), h / 2);
    if (!rx || !ry) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
    return `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
  }
  return null;
}
/** A `transform` attribute as one matrix. */
function transformOf(value: string | undefined): Matrix {
  let m = IDENTITY;
  for (const [, name, list] of (value || "").matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const v = list.trim().split(/[\s,]+/).map(Number).filter(Number.isFinite), rad = ((v[0] || 0) * Math.PI) / 180;
    let t: Matrix = IDENTITY;
    if (name === "matrix" && v.length === 6) t = v as Matrix;
    else if (name === "translate") t = [1, 0, 0, 1, v[0] || 0, v[1] || 0];
    else if (name === "scale") t = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else if (name === "rotate") {
      const r: Matrix = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0];
      t = v.length >= 3 ? multiply(multiply([1, 0, 0, 1, v[1], v[2]], r), [1, 0, 0, 1, -v[1], -v[2]]) : r;
    } else if (name === "skewX") t = [1, 0, Math.tan(rad), 1, 0, 0];
    else if (name === "skewY") t = [1, Math.tan(rad), 0, 1, 0, 0];
    m = multiply(m, t);
  }
  return m;
}
/** An element's attributes; presentation properties written in `style` count as attributes. */
function attributesOf(text: string): Attributes {
  const out: Attributes = {};
  for (const [, name, , double, single] of text.matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[name.toLowerCase()] = double ?? single ?? "";
  for (const part of (out.style || "").split(";")) {
    const at = part.indexOf(":");
    if (at > 0) out[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
  }
  return out;
}
type Paint = { fill: string; stroke: string; rule: string; hidden: boolean };
const paintOf = (a: Attributes, from: Paint): Paint => ({
  fill: a.fill ?? from.fill, stroke: a.stroke ?? from.stroke, rule: a["fill-rule"] ?? from.rule,
  hidden: from.hidden || a.display === "none" || a.visibility === "hidden" || a.opacity === "0",
});
const painted = (value: string) => !!value && value !== "none" && value !== "transparent";
/** What is not drawn where it stands: definitions, and what the reader can't follow. */
const UNDRAWN = new Set(["defs", "clippath", "mask", "symbol", "pattern", "marker", "lineargradient", "radialgradient", "filter", "style", "script", "metadata", "title", "desc", "text", "foreignobject", "image"]);

// Geometry ------------------------------------------------------------------------------------------------------------
const endOf = (s: Segment): Point => (s.length === 2 ? s : [s[4], s[5]]);
/** A subpath as a polygon: its curves sampled, for areas and insides. */
function outline(s: Subpath): Point[] {
  const out: Point[] = [s.start];
  let [x, y] = s.start;
  for (const seg of s.segments) {
    if (seg.length === 2) out.push(seg);
    else for (let i = 1; i <= 6; i++) {
      const t = i / 6, u = 1 - t;
      out.push([u * u * u * x + 3 * u * u * t * seg[0] + 3 * u * t * t * seg[2] + t * t * t * seg[4], u * u * u * y + 3 * u * u * t * seg[1] + 3 * u * t * t * seg[3] + t * t * t * seg[5]]);
    }
    [x, y] = endOf(seg);
  }
  return out;
}
const area = (p: Point[]) => p.reduce((sum, [x, y], i) => { const [nx, ny] = p[(i + 1) % p.length]; return sum + (x * ny - nx * y); }, 0) / 2;
function inside([x, y]: Point, p: Point[]) {
  let hit = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
/** The subpath drawn the other way round. */
function reversed(s: Subpath): Subpath {
  const ends: Point[] = [s.start, ...s.segments.map(endOf)], segments: Segment[] = [];
  for (let i = s.segments.length - 1; i >= 0; i--) {
    const seg = s.segments[i], to = ends[i];
    segments.push(seg.length === 2 ? to : [seg[2], seg[3], seg[0], seg[1], to[0], to[1]]);
  }
  return { start: ends.at(-1)!, segments, closed: s.closed };
}
/**
 * A shape filled by the even-odd rule, turned so that the usual rule (non-zero winding, the only one the renderer
 * has) fills the same: every contour inside an odd number of others runs against them, so it is a hole.
 */
function evenOdd(shape: Subpath[]): Subpath[] {
  const outlines = shape.map(outline);
  return shape.map((s, i) => {
    const depth = outlines.reduce((count, other, j) => count + (j !== i && inside(outlines[i][0], other) ? 1 : 0), 0);
    return (area(outlines[i]) > 0) === (depth % 2 === 0) ? s : reversed(s);
  });
}

// The icon ------------------------------------------------------------------------------------------------------------
const r2 = (v: number) => String(Math.round(v * 100) / 100);
export type SvgIconResult = { icon: IconShape } | { error: string };
/**
 * An SVG file as an icon. `fit`: "content" scales what is drawn to fill the grid (an uploaded file, whatever its
 * page); "box" keeps the file's own view box (an icon drawn on a 24-unit grid stays as its designer placed it).
 */
export function svgIcon(svg: string, fit: "content" | "box" = "content"): SvgIconResult {
  if (typeof svg !== "string" || !svg.trim()) return { error: "The file is empty." };
  if (svg.length > SVG_MAX) return { error: "The file is too large for an icon." };
  const source = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  if (!/<svg[\s>]/i.test(source)) return { error: "This is not an SVG file." };
  const stack: { matrix: Matrix; paint: Paint; undrawn: boolean }[] = [{ matrix: IDENTITY, paint: { fill: "black", stroke: "none", rule: "nonzero", hidden: false }, undrawn: false }];
  const fills: Subpath[][] = [], strokes: Subpath[] = [];
  let box: [number, number, number, number] | null = null;
  for (const [, closing, name, text, selfClosing] of source.matchAll(/<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/g)) {
    const tag = name.toLowerCase().replace(/^svg:/, ""), top = stack.at(-1)!;
    if (closing) { if (stack.length > 1) stack.pop(); continue; }
    const a = attributesOf(text), paint = paintOf(a, top.paint), matrix = multiply(top.matrix, transformOf(a.transform));
    const undrawn = top.undrawn || UNDRAWN.has(tag);
    if (tag === "svg" && !box) {
      const v = (a.viewbox || "").trim().split(/[\s,]+/).map(Number);
      if (v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0) box = v as [number, number, number, number];
      else if (n(a.width) > 0 && n(a.height) > 0) box = [0, 0, n(a.width), n(a.height)];
    }
    const data = undrawn || paint.hidden ? null : shapeData(tag, a);
    if (data) {
      const shape = subpaths(data).map((s): Subpath => ({
        start: apply(matrix, s.start), closed: s.closed,
        segments: s.segments.map((g): Segment => (g.length === 2 ? apply(matrix, g) : [...apply(matrix, [g[0], g[1]]), ...apply(matrix, [g[2], g[3]]), ...apply(matrix, [g[4], g[5]])] as Segment)),
      }));
      // A line has no inside to fill, whatever the file says.
      if (painted(paint.fill) && tag !== "line") fills.push(paint.rule === "evenodd" ? evenOdd(shape) : shape);
      if (painted(paint.stroke)) strokes.push(...shape);
    }
    if (!selfClosing) stack.push({ matrix, paint, undrawn });
  }
  const filled = fills.flat();
  // A line icon is strokes with nothing filled; anything else is read as filled shapes.
  const mode: IconMode = strokes.length && strokes.length >= filled.length ? "stroke" : "fill";
  const shapes = mode === "stroke" ? strokes : filled;
  if (!shapes.length) return { error: "There is nothing to draw in this file: an icon needs paths or shapes (not text or pictures)." };
  const points = shapes.flatMap(outline);
  if (points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return { error: "This file's shapes can't be read." };
  // Onto the 24-unit grid: the file's own view box, or what is drawn with a little room around it.
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const drawn: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const frame = fit === "box" && box ? box : drawn, room = fit === "box" && box ? 0 : mode === "stroke" ? 2 : 1;
  const side = Math.max(frame[2], frame[3]);
  if (!(side > 0)) return { error: "This file's shapes have no size." };
  const k = (24 - 2 * room) / side, dx = (24 - frame[2] * k) / 2 - frame[0] * k, dy = (24 - frame[3] * k) / 2 - frame[1] * k;
  const at = (x: number, y: number) => `${r2(x * k + dx)} ${r2(y * k + dy)}`;
  let d = "";
  for (const s of shapes) {
    d += `M${at(...s.start)}`;
    for (const g of s.segments) d += g.length === 2 ? `L${at(...g)}` : `C${at(g[0], g[1])} ${at(g[2], g[3])} ${at(g[4], g[5])}`;
    // A filled contour ends where it began.
    const end = endOf(s.segments.at(-1)!);
    if (mode === "fill" && (end[0] !== s.start[0] || end[1] !== s.start[1])) d += `L${at(...s.start)}`;
  }
  if (d.length > ICON_PATH_MAX) return { error: "This drawing is too detailed for an icon. Use a simpler one." };
  return { icon: { d, mode } };
}
/** Whether a text is path data as the library keeps it: moves, lines and cubic curves in plain numbers. */
export const isIconPath = (d: unknown): d is string => typeof d === "string" && d.length <= ICON_PATH_MAX && /^M-?[\d.]+ -?[\d.]+([MLC]-?[\d.]+( -?[\d.]+)*)+$/.test(d);
