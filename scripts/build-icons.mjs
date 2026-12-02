// Builds shared/icons.ts: the icon library of the explainer graphics (shared/graphics.ts). The icons are Lucide's
// (ISC licence, the set the app's own interface uses): each is read from lucide-react, and its shapes (paths, lines,
// circles, rectangles) are turned into plain path data of moves, lines and cubic curves in absolute coordinates on
// the icon's 24 × 24 grid. The browser draws that with a canvas path and the renderer with an ASS drawing, so both
// show the same icon.
//
// To add an icon: add a line to LIBRARY below (its Lucide name, what it shows, its category) and run
//   node scripts/build-icons.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = join(root, "node_modules/lucide-react/dist/esm/icons");

/** [Lucide name, what it shows (the words people and the planner search by), category]. */
const LIBRARY = [
  // Money
  ["landmark", "Bank", "money"], ["banknote", "Cash, money", "money"], ["coins", "Coins, savings", "money"], ["credit-card", "Card, payment", "money"],
  ["wallet", "Wallet, budget", "money"], ["piggy-bank", "Savings", "money"], ["percent", "Percent, interest rate", "money"], ["receipt", "Bill, receipt, fee", "money"],
  ["hand-coins", "Loan, payment", "money"], ["circle-dollar-sign", "Price, cost", "money"], ["euro", "Euro", "money"], ["badge-percent", "Discount, offer", "money"],
  ["trending-up", "Growth, rise", "money"], ["trending-down", "Fall, loss", "money"], ["chart-column", "Chart, statistics", "money"], ["chart-pie", "Share, split", "money"],
  ["chart-line", "Trend, graph", "money"], ["calculator", "Calculation", "money"], ["scale", "Balance, law, compare", "money"], ["tag", "Price tag", "money"],
  ["shopping-cart", "Shopping, buy", "money"], ["store", "Shop, store", "money"], ["gift", "Gift, bonus", "money"], ["gem", "Value, premium", "money"],
  // Work
  ["briefcase", "Work, job, business", "work"], ["building-2", "Company, office", "work"], ["handshake", "Deal, agreement", "work"], ["file-text", "Document, contract", "work"],
  ["signature", "Signature, sign", "work"], ["clipboard-list", "Plan, checklist", "work"], ["presentation", "Presentation", "work"], ["megaphone", "Marketing, announcement", "work"],
  ["mail", "Email, letter", "work"], ["phone", "Call, phone", "work"], ["message-circle", "Message, chat", "work"], ["users", "Team, people, customers", "work"],
  ["user", "Person, customer", "work"], ["user-check", "Approved person, hire", "work"], ["target", "Goal, target", "work"], ["rocket", "Launch, start-up", "work"],
  ["lightbulb", "Idea, tip", "work"], ["puzzle", "Solution, fit", "work"], ["layers", "Layers, levels", "work"], ["list-checks", "Tasks, to-do", "work"],
  // Home and life
  ["house", "Home, house, mortgage", "home"], ["key-round", "Key, access", "home"], ["door-open", "Door, entry", "home"], ["bed", "Bed, sleep", "home"],
  ["sofa", "Living room, comfort", "home"], ["car", "Car, drive", "home"], ["hammer", "Build, repair", "home"], ["wrench", "Tool, fix", "home"],
  ["paint-roller", "Renovation, paint", "home"], ["plug", "Electricity, power", "home"], ["droplet", "Water", "home"], ["flame", "Fire, heat, hot", "home"],
  ["thermometer", "Temperature", "home"], ["baby", "Baby, child", "home"], ["heart", "Love, favourite", "home"], ["smile", "Happy, satisfied", "home"],
  ["frown", "Unhappy, problem", "home"], ["paw-print", "Pet, animal", "home"], ["shirt", "Clothes, fashion", "home"], ["shopping-bag", "Purchase, bag", "home"],
  // Health and food
  ["heart-pulse", "Health, heartbeat", "health"], ["pill", "Medicine, pill", "health"], ["stethoscope", "Doctor", "health"], ["dumbbell", "Fitness, training", "health"],
  ["brain", "Brain, mind, psychology", "health"], ["activity", "Activity, pulse", "health"], ["apple", "Healthy food, fruit", "health"], ["utensils", "Meal, restaurant", "health"],
  ["coffee", "Coffee, break", "health"], ["cooking-pot", "Cooking", "health"], ["salad", "Salad, diet", "health"], ["moon", "Night, sleep", "health"],
  ["sun", "Day, sun, energy", "health"], ["bike", "Bike, sport", "health"], ["footprints", "Steps, walk", "health"], ["leaf", "Nature, eco", "health"],
  // Travel and places
  ["plane", "Flight, travel", "travel"], ["map-pin", "Place, location", "travel"], ["map", "Map, route", "travel"], ["globe", "World, international", "travel"],
  ["compass", "Direction, explore", "travel"], ["luggage", "Luggage, trip", "travel"], ["train-front", "Train", "travel"], ["ship", "Ship, sea", "travel"],
  ["mountain", "Mountain, challenge", "travel"], ["tent", "Camping", "travel"], ["trees", "Forest, park", "travel"], ["waves", "Sea, water", "travel"],
  ["cloud-rain", "Rain, weather", "travel"], ["snowflake", "Cold, winter", "travel"], ["hotel", "Hotel", "travel"], ["fuel", "Fuel, petrol", "travel"],
  // Tech and media
  ["smartphone", "Phone, app", "tech"], ["laptop", "Laptop, computer", "tech"], ["monitor", "Screen", "tech"], ["wifi", "Internet, connection", "tech"],
  ["cloud", "Cloud", "tech"], ["database", "Data", "tech"], ["code", "Code, programming", "tech"], ["bot", "AI, robot", "tech"],
  ["cpu", "Chip, processor", "tech"], ["camera", "Camera, photo", "tech"], ["video", "Video", "tech"], ["mic", "Microphone, podcast", "tech"],
  ["headphones", "Audio, listen", "tech"], ["search", "Search, look closer", "tech"], ["settings", "Settings", "tech"], ["link", "Link", "tech"],
  ["download", "Download", "tech"], ["share-2", "Share", "tech"], ["globe-lock", "Online security", "tech"], ["mouse-pointer-click", "Click", "tech"],
  // Learning
  ["graduation-cap", "Education, degree", "learn"], ["book-open", "Book, learn, read", "learn"], ["pencil", "Write, edit", "learn"], ["notebook-pen", "Notes", "learn"],
  ["school", "School", "learn"], ["languages", "Language, translation", "learn"], ["microscope", "Science, research", "learn"], ["flask-conical", "Experiment, test", "learn"],
  // Time
  ["clock", "Time", "time"], ["calendar", "Date, deadline", "time"], ["hourglass", "Waiting, patience", "time"], ["timer", "Timer, speed", "time"],
  ["alarm-clock", "Alarm, wake up", "time"], ["history", "History, past", "time"], ["calendar-check", "Scheduled, booked", "time"], ["refresh-cw", "Repeat, renew", "time"],
  // Signs
  ["check", "Yes, done, right", "signs"], ["x", "No, wrong", "signs"], ["circle-check", "Approved, correct", "signs"], ["circle-x", "Rejected, mistake", "signs"],
  ["triangle-alert", "Warning, risk", "signs"], ["circle-alert", "Attention, important", "signs"], ["info", "Information", "signs"], ["circle-help", "Question", "signs"],
  ["ban", "Forbidden, avoid", "signs"], ["shield-check", "Protection, safe, insurance", "signs"], ["lock", "Locked, secure", "signs"], ["lock-open", "Open, unlocked", "signs"],
  ["eye", "See, visible", "signs"], ["eye-off", "Hidden", "signs"], ["star", "Star, best, rating", "signs"], ["award", "Award, quality", "signs"],
  ["trophy", "Win, success", "signs"], ["flag", "Milestone, flag", "signs"], ["zap", "Fast, energy", "signs"], ["sparkles", "New, special", "signs"],
  ["crown", "Premium, leader", "signs"], ["thumbs-up", "Good, like", "signs"], ["thumbs-down", "Bad, dislike", "signs"], ["plus", "Plus, add", "signs"],
  ["minus", "Minus, less", "signs"], ["equal", "Equal", "signs"], ["arrow-right", "Next, leads to", "signs"], ["arrow-up", "Up, more", "signs"],
  ["arrow-down", "Down, less", "signs"], ["arrow-up-right", "Increase", "signs"], ["repeat", "Cycle, again", "signs"], ["infinity", "Unlimited, forever", "signs"],
  ["scissors", "Cut", "signs"], ["magnet", "Attract", "signs"], ["anchor", "Stable, anchor", "signs"], ["hand", "Stop, hand", "signs"],
];
export const CATEGORIES = { money: "Money", work: "Work", home: "Home and life", health: "Health and food", travel: "Travel and places", tech: "Tech and media", learn: "Learning", time: "Time", signs: "Signs" };

// SVG path data → absolute moves, lines and cubic curves ---------------------------------------------------------------
const r = (n) => String(Math.round(n * 100) / 100);
/** Splits path data into commands with their numbers; an arc's two flags may be written without separators. */
function commands(d) {
  const out = [];
  let i = 0;
  const number = () => {
    const m = /^[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(d.slice(i));
    if (!m) return null;
    i += m[0].length;
    return Number(m[1]);
  };
  const flag = () => {
    const m = /^[\s,]*([01])/.exec(d.slice(i));
    if (!m) throw new Error(`arc flag expected in ${d}`);
    i += m[0].length;
    return Number(m[1]);
  };
  const counts = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  for (;;) {
    const m = /^[\s,]*([MmLlHhVvCcSsQqTtAaZz])/.exec(d.slice(i));
    if (!m) break;
    i += m[0].length;
    const letter = m[1], count = counts[letter.toUpperCase()];
    if (!count) { out.push({ letter, args: [] }); continue; }
    let first = true;
    for (;;) {
      const args = [];
      for (let k = 0; k < count; k++) {
        const v = letter.toUpperCase() === "A" && (k === 3 || k === 4) ? flag() : number();
        if (v === null) { if (k === 0 && !first) break; throw new Error(`number expected in ${d}`); }
        args.push(v);
      }
      if (args.length < count) break;
      // After a move, further pairs are lines.
      out.push({ letter: first || letter.toUpperCase() !== "M" ? letter : letter === "M" ? "L" : "l", args });
      first = false;
      if (!/^[\s,]*[+-.\d]/.test(d.slice(i))) break;
    }
  }
  return out;
}
/** An elliptical arc from (x1,y1) to (x2,y2) as cubic curves: [[c1x,c1y,c2x,c2y,x,y], …]. */
function arc(x1, y1, rx, ry, angle, large, sweep, x2, y2) {
  if (!rx || !ry) return [[x1, y1, x2, y2, x2, y2]];
  const phi = (angle * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, xp = cos * dx + sin * dy, yp = -sin * dx + cos * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
  const num = Math.max(0, rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp), den = rx * rx * yp * yp + ry * ry * xp * xp;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(num / den || 0), cxp = (k * rx * yp) / ry, cyp = (-k * ry * xp) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
  let t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry), dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const parts = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9)), step = dt / parts, t = (4 / 3) * Math.tan(step / 4), out = [];
  const point = (a) => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  const tangent = (a) => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  for (let n = 0; n < parts; n++) {
    const a = t1 + n * step, b = a + step, [ax, ay] = point(a), [bx, by] = point(b), [tax, tay] = tangent(a), [tbx, tby] = tangent(b);
    out.push([ax + t * tax, ay + t * tay, bx - t * tbx, by - t * tby, bx, by]);
  }
  out[out.length - 1][4] = x2; out[out.length - 1][5] = y2;
  return out;
}
/** Path data as absolute "M x y", "L x y" and "C x1 y1 x2 y2 x y"; a closed subpath ends with a line to its start. */
function absolute(d) {
  const out = [];
  let x = 0, y = 0, sx = 0, sy = 0, px = null, py = null, last = "";
  for (const { letter, args } of commands(d)) {
    const rel = letter !== letter.toUpperCase(), c = letter.toUpperCase(), ox = rel ? x : 0, oy = rel ? y : 0;
    if (c === "M") { x = args[0] + ox; y = args[1] + oy; sx = x; sy = y; out.push(`M${r(x)} ${r(y)}`); }
    else if (c === "L") { x = args[0] + ox; y = args[1] + oy; out.push(`L${r(x)} ${r(y)}`); }
    else if (c === "H") { x = args[0] + ox; out.push(`L${r(x)} ${r(y)}`); }
    else if (c === "V") { y = args[0] + oy; out.push(`L${r(x)} ${r(y)}`); }
    else if (c === "Z") { if (x !== sx || y !== sy) out.push(`L${r(sx)} ${r(sy)}`); x = sx; y = sy; }
    else if (c === "C" || c === "S") {
      let c1x, c1y, rest;
      if (c === "C") { c1x = args[0] + ox; c1y = args[1] + oy; rest = args.slice(2); }
      else { c1x = "CS".includes(last) && px !== null ? 2 * x - px : x; c1y = "CS".includes(last) && py !== null ? 2 * y - py : y; rest = args; }
      const c2x = rest[0] + ox, c2y = rest[1] + oy, ex = rest[2] + ox, ey = rest[3] + oy;
      out.push(`C${r(c1x)} ${r(c1y)} ${r(c2x)} ${r(c2y)} ${r(ex)} ${r(ey)}`);
      px = c2x; py = c2y; x = ex; y = ey;
    } else if (c === "Q" || c === "T") {
      let qx, qy, rest;
      if (c === "Q") { qx = args[0] + ox; qy = args[1] + oy; rest = args.slice(2); }
      else { qx = "QT".includes(last) && px !== null ? 2 * x - px : x; qy = "QT".includes(last) && py !== null ? 2 * y - py : y; rest = args; }
      const ex = rest[0] + ox, ey = rest[1] + oy;
      out.push(`C${r(x + (2 / 3) * (qx - x))} ${r(y + (2 / 3) * (qy - y))} ${r(ex + (2 / 3) * (qx - ex))} ${r(ey + (2 / 3) * (qy - ey))} ${r(ex)} ${r(ey)}`);
      px = qx; py = qy; x = ex; y = ey;
    } else if (c === "A") {
      const ex = args[5] + ox, ey = args[6] + oy;
      for (const s of arc(x, y, args[0], args[1], args[2], args[3], args[4], ex, ey)) out.push(`C${s.map(r).join(" ")}`);
      x = ex; y = ey;
    }
    if (!"CSQT".includes(c)) { px = null; py = null; }
    last = c;
  }
  return out.join("");
}
/** One shape of an icon as path data. */
function shape([tag, a]) {
  const n = (v, fallback = 0) => (v === undefined ? fallback : Number(v));
  if (tag === "path") return a.d;
  if (tag === "line") return `M${a.x1} ${a.y1}L${a.x2} ${a.y2}`;
  if (tag === "polyline" || tag === "polygon") {
    const p = String(a.points).trim().split(/[\s,]+/).map(Number);
    let d = `M${p[0]} ${p[1]}`;
    for (let i = 2; i < p.length; i += 2) d += `L${p[i]} ${p[i + 1]}`;
    return tag === "polygon" ? `${d}Z` : d;
  }
  if (tag === "circle" || tag === "ellipse") {
    const cx = n(a.cx), cy = n(a.cy), rx = n(tag === "circle" ? a.r : a.rx), ry = n(tag === "circle" ? a.r : a.ry);
    return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
  }
  if (tag === "rect") {
    const x = n(a.x), y = n(a.y), w = n(a.width), h = n(a.height), rx = Math.min(n(a.rx ?? a.ry), w / 2), ry = Math.min(n(a.ry ?? a.rx), h / 2);
    if (!rx || !ry) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
    return `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
  }
  throw new Error(`An icon shape this script doesn't know: ${tag}`);
}
/** The shapes of one Lucide icon, read from its module's source (a list of [tag, attributes]). */
function shapesOf(name) {
  const file = join(iconsDir, `${name}.js`);
  if (!existsSync(file)) throw new Error(`Lucide has no icon "${name}" in the installed version.`);
  const source = readFileSync(file, "utf8"), list = /createLucideIcon\("[^"]+",\s*(\[[\s\S]*?\])\s*\);/.exec(source);
  if (!list) throw new Error(`Couldn't read the icon "${name}".`);
  return Function(`return ${list[1]}`)();
}

const seen = new Set();
const entries = LIBRARY.map(([name, label, category]) => {
  if (seen.has(name)) throw new Error(`"${name}" is listed twice.`);
  seen.add(name);
  if (!CATEGORIES[category]) throw new Error(`"${name}" has no known category.`);
  return { name, label, category, d: shapesOf(name).map((s) => absolute(shape(s))).join("") };
});
const file = `// Generated by scripts/build-icons.mjs (run it to add icons): the icon library of the explainer graphics.
// Icons from Lucide (https://lucide.dev, ISC licence), as path data on a 24 × 24 grid: absolute moves (M), lines (L)
// and cubic curves (C) only, to be stroked. The browser draws them with a canvas path, the renderer as an ASS drawing.

export const iconCategories = ${JSON.stringify(CATEGORIES)} as const;
export type IconCategory = keyof typeof iconCategories;
/** The library: each icon's id, what it shows (searched by people and read by the planner) and its category. */
export const iconLibrary: readonly { id: string; label: string; category: IconCategory }[] = [
${entries.map((e) => `  { id: ${JSON.stringify(e.name)}, label: ${JSON.stringify(e.label)}, category: ${JSON.stringify(e.category)} },`).join("\n")}
];
const paths: Record<string, string> = {
${entries.map((e) => `  ${JSON.stringify(e.name)}: ${JSON.stringify(e.d)},`).join("\n")}
};
/** An icon's path data, or undefined for an id the library doesn't have. */
export const iconPath = (id: string | undefined | null): string | undefined => (id ? paths[id] : undefined);
export const hasIcon = (id: unknown): id is string => typeof id === "string" && id in paths;

export type IconSegment = [number, number] | [number, number, number, number, number, number];
export type IconSubpath = { start: [number, number]; segments: IconSegment[] };
const parsed = new Map<string, IconSubpath[]>();
/** An icon's strokes: each a start point and its lines ([x, y]) and curves ([c1x, c1y, c2x, c2y, x, y]). */
export function iconStrokes(id: string): IconSubpath[] {
  const known = parsed.get(id);
  if (known) return known;
  const out: IconSubpath[] = [];
  for (const m of (paths[id] ?? "").matchAll(/([MLC])([^MLC]*)/g)) {
    const n = m[2].trim().split(/\\s+/).map(Number);
    if (m[1] === "M") out.push({ start: [n[0], n[1]], segments: [] });
    else out.at(-1)?.segments.push(n as IconSegment);
  }
  parsed.set(id, out);
  return out;
}
`;
writeFileSync(join(root, "shared/icons.ts"), file);
console.log(`${entries.length} icons, ${Math.round(file.length / 1024)} KB`);
