import { describe, expect, it } from "vitest";
import worker from "../server/index";
import { acceptGraphics } from "../server/graphics";
import { emptyAss, withItems } from "../server/caption-ass";
import { knownIcons, labelOf } from "../server/graphic-icons";
import { graphicIcons, graphicScenes, graphicsSchema } from "../shared/graphics";
import { customIcons, hasIcon, iconLibrary, iconMode, iconPath, iconStrokes, registerIcons } from "../shared/icons";
import { ICON_PATH_MAX, isIconPath, svgIcon, SVG_MAX } from "../shared/svg-icon";
import type { CaptionWord } from "../shared/captions";
import { call, signedIn, testEnv } from "./helpers";

// The icon library's own part: SVG files an administrator uploads become icons of the explainer graphics
// (shared/svg-icon.ts reads them, server/graphic-icons.ts keeps them, shared/icons.ts offers and draws them).

const read = (svg: string, fit?: "content" | "box") => {
  const r = svgIcon(svg, fit);
  if ("error" in r) throw new Error(r.error);
  return r.icon;
};
/** A path's contours as points, and each one's signed area. */
const contours = (d: string) => [...d.matchAll(/M([^M]+)/g)].map((m) => [...m[0].matchAll(/[MLC]([^MLC]+)/g)].map((s) => s[1].trim().split(" ").map(Number).slice(-2)));
const area = (p: number[][]) => p.reduce((sum, [x, y], i) => { const [nx, ny] = p[(i + 1) % p.length]; return sum + (x * ny - nx * y); }, 0) / 2;
const numbers = (d: string) => [...d.matchAll(/-?[\d.]+/g)].map((m) => Number(m[0]));

const LINE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>`;
const SOLID = `<?xml version="1.0"?><!-- a ring --><svg viewBox="0 0 100 100"><path fill-rule="evenodd" fill="#c00" d="M10 10h80v80h-80z M30 30h40v40h-40z"/></svg>`;

describe("An SVG file as an icon", () => {
  it("is read as strokes when it is a line icon, on its own grid or fitted to the library's", () => {
    const own = read(LINE, "box");
    expect(own.mode).toBe("stroke");
    expect(isIconPath(own.d)).toBe(true);
    // The clock's hands as drawn: from (12, 6) down to the centre, then to (16, 14).
    expect(own.d).toContain("M12 6L12 12L16 14");
    // Fitted: what is drawn fills the grid with room for the line's width.
    const fitted = read(`<svg viewBox="0 0 512 512"><path fill="none" stroke="#000" d="M100 200 L400 200 L400 300"/></svg>`);
    expect(fitted).toEqual({ mode: "stroke", d: "M2 8.67L22 8.67L22 15.33" });
    // Presentation written as a style counts too.
    expect(read(`<svg viewBox="0 0 10 10"><path style="fill:none;stroke:#123" d="M0 0L10 10"/></svg>`).mode).toBe("stroke");
  });

  it("is read as filled shapes when it is a solid icon, with holes kept as holes", () => {
    const ring = read(SOLID);
    expect(ring.mode).toBe("fill");
    expect(isIconPath(ring.d)).toBe(true);
    const [outer, inner] = contours(ring.d);
    // The renderer fills by winding: the hole runs against its outside.
    expect(Math.sign(area(outer))).toBe(-Math.sign(area(inner)));
    expect(Math.min(...numbers(ring.d))).toBe(1);
    expect(Math.max(...numbers(ring.d))).toBe(23);
    // Without the even-odd rule the file's own directions are kept (it already fills as its designer saw it).
    const [a, b] = contours(read(SOLID.replace(' fill-rule="evenodd"', "")).d);
    expect(Math.sign(area(a))).toBe(Math.sign(area(b)));
    // An open filled shape is closed; shapes of several colours become one icon in one colour.
    expect(read(`<svg viewBox="0 0 10 10"><path d="M0 0L10 0L10 10"/></svg>`).d).toBe("M1 1L23 1L23 23L1 1");
    expect(contours(read(`<svg viewBox="0 0 20 10"><rect width="8" height="8" fill="red"/><circle cx="15" cy="5" r="4" fill="blue"/></svg>`).d)).toHaveLength(2);
  });

  it("follows groups and transforms, and reads every basic shape", () => {
    // Two squares, the second moved by its group: 40 wide and 10 high together.
    const two = read(`<svg><rect width="10" height="10"/><g transform="translate(20 0)"><rect transform="translate(10)" width="10" height="10"/></g></svg>`);
    const [first, second] = contours(two.d).map((c) => c.map((p) => p[0]));
    expect([Math.min(...first), Math.max(...first), Math.min(...second), Math.max(...second)]).toEqual([1, 6.5, 17.5, 23]);
    // A rotation turns a horizontal line upright; a scale and a matrix place it.
    expect(read(`<svg viewBox="0 0 24 24"><line stroke="#000" x1="2" y1="12" x2="22" y2="12" transform="rotate(90 12 12)"/></svg>`, "box").d).toBe("M12 2L12 22");
    expect(read(`<svg viewBox="0 0 24 24"><g transform="matrix(2 0 0 2 2 2)"><polyline stroke="#000" fill="none" points="0,0 5,5 10,0"/></g></svg>`, "box").d).toBe("M2 2L12 12L22 2");
    for (const shape of [`<ellipse cx="12" cy="12" rx="8" ry="4"/>`, `<rect x="2" y="2" width="20" height="20" rx="4"/>`, `<polygon points="12,2 22,22 2,22"/>`, `<path d="M2 2h20v20H2zm4 4q6 8 12 0t-4 8a4 4 0 1 1-8 0s2-3 4-1"/>`])
      expect(isIconPath(read(`<svg viewBox="0 0 24 24">${shape}</svg>`).d)).toBe(true);
  });

  it("keeps only geometry: no scripts, text, pictures, definitions or hidden parts", () => {
    const icon = read(`<svg viewBox="0 0 24 24" onload="alert(1)"><script>alert(1)</script><style>path{fill:red}</style>
      <defs><clipPath id="c"><rect width="1" height="1"/></clipPath><path id="unused" d="M0 0h24v24z"/></defs>
      <text x="1" y="9">Hello</text><image href="https://example.com/x.png" width="24" height="24"/>
      <g display="none"><rect width="24" height="24"/></g><rect width="3" height="3" opacity="0"/>
      <path d="M4 4h16v16H4z"/></svg>`, "box");
    // Only the square that is drawn; what is kept is numbers and the three letters of a path.
    expect(icon).toEqual({ mode: "fill", d: "M4 4L20 4L20 20L4 20L4 4" });
    expect(icon.d).toMatch(/^[MLC\d. -]+$/);
  });

  it("says what is wrong with a file that is no icon", () => {
    const error = (svg: string) => { const r = svgIcon(svg); return "error" in r ? r.error : null; };
    expect(error("")).toMatch(/empty/);
    expect(error("<html><body>hi</body></html>")).toMatch(/not an SVG/);
    expect(error(`<svg viewBox="0 0 24 24"><text>A</text></svg>`)).toMatch(/nothing to draw/);
    expect(error(`<svg viewBox="0 0 24 24"><path d="M5 5"/></svg>`)).toMatch(/nothing to draw/);
    expect(error("<svg>" + " ".repeat(SVG_MAX) + "</svg>")).toMatch(/too large/);
    // An illustration with thousands of points is not an icon.
    const detailed = `<svg viewBox="0 0 2000 2000"><path d="M0 0${Array.from({ length: 1500 }, (_, i) => `L${i} ${(i * 37) % 1999}`).join("")}z"/></svg>`;
    expect(error(detailed)).toMatch(/too detailed/);
    expect(isIconPath("M0 0L1 1" + "L1 1".repeat(ICON_PATH_MAX))).toBe(false);
    expect(isIconPath("M0 0L1 1<script>")).toBe(false);
  });
});

describe("The site's own icons", () => {
  async function setup() {
    const { env, sqlite } = testEnv({ MEDIA_ENABLED: "true" });
    const admin = signedIn(sqlite, "admin@example.com"), user = signedIn(sqlite);
    for (const u of [admin, user]) await call(worker, env, "GET", "/api/auth/me", undefined, u.cookie);
    const as = (who: { cookie: string }) => (method: string, path: string, body?: unknown) => call(worker, env, method, path, body, who.cookie);
    return { env, sqlite, admin: as(admin), user: as(user) };
  }

  it("are uploaded by an administrator into a collection, named after their files, and offered to everyone signed in", async () => {
    const { admin, user } = await setup();
    expect((await user("GET", "/api/admin/icons")).status).toBe(404);
    expect((await user("POST", "/api/admin/icons", { collection: "History", icons: [{ name: "a.svg", svg: LINE }] })).status).toBe(404);
    expect((await user("GET", "/api/graphics/icons")).data.icons).toEqual([]);
    const sent = await admin("POST", "/api/admin/icons", { collection: " History ", icons: [
      { name: "roman-helmet_2.svg", svg: SOLID }, { name: "Clock.SVG", svg: LINE }, { name: "notes.svg", svg: "<svg><text>hi</text></svg>" }, { name: "photo.svg", svg: "not a drawing" },
    ] });
    expect(sent.status).toBe(200);
    // What can't be read is said by name; the rest is added.
    expect(sent.data.failed).toEqual([{ name: "notes.svg", error: expect.stringMatching(/nothing to draw/) }, { name: "photo.svg", error: expect.stringMatching(/not an SVG/) }]);
    expect(sent.data.added.map((i: any) => [i.collection, i.label, i.mode, i.active])).toEqual([["History", "Roman helmet 2", "fill", true], ["History", "Clock", "stroke", true]]);
    const [helmet, clock] = sent.data.added;
    expect(helmet.id).toMatch(/^u-[0-9a-f]{10}$/);
    const listed = (await user("GET", "/api/graphics/icons")).data.icons;
    expect(listed.map((i: any) => i.id).sort()).toEqual([helmet.id, clock.id].sort());
    expect(listed.every((i: any) => isIconPath(i.path))).toBe(true);
    // The library knows them now, beside the built-in ones.
    expect(hasIcon(helmet.id)).toBe(true);
    expect(iconMode(helmet.id)).toBe("fill");
    expect(iconMode(clock.id)).toBe("stroke");
    expect(customIcons().map((i) => i.label)).toEqual(["Clock", "Roman helmet 2"]);
    expect(iconLibrary.some((i) => i.id === helmet.id)).toBe(false);
    expect(labelOf("  .svg")).toBe("Icon");
    // Bad requests: no name, no files.
    expect((await admin("POST", "/api/admin/icons", { collection: " ", icons: [{ name: "a.svg", svg: LINE }] })).status).toBe(400);
    expect((await admin("POST", "/api/admin/icons", { collection: "History", icons: [] })).status).toBe(400);
  });

  it("are renamed, hidden (still drawn where they are used) and deleted, alone or as a collection", async () => {
    const { admin, user } = await setup();
    const { added: [a, b] } = (await admin("POST", "/api/admin/icons", { collection: "Brand", icons: [{ name: "logo.svg", svg: SOLID }, { name: "mark.svg", svg: LINE }] })).data;
    expect((await admin("PATCH", `/api/admin/icons/${a.id}`, { label: "Our logo" })).status).toBe(200);
    expect((await admin("PATCH", `/api/admin/icons/${a.id}`, { active: false })).status).toBe(200);
    const listed = (await admin("GET", "/api/admin/icons")).data.icons;
    expect(listed.find((i: any) => i.id === a.id)).toMatchObject({ label: "Our logo", active: false });
    // Hidden: not chosen any more, by people or by the planner, but a video that has it still shows it.
    expect(hasIcon(a.id)).toBe(false);
    expect(customIcons().map((i) => i.id)).toEqual([b.id]);
    expect(iconPath(a.id)).toBe(a.path);
    expect((await user("GET", "/api/graphics/icons")).data.icons).toHaveLength(2);
    expect((await admin("PATCH", "/api/admin/icons/collections", { from: "Brand", to: "My brand" })).status).toBe(200);
    expect(new Set((await admin("GET", "/api/admin/icons")).data.icons.map((i: any) => i.collection))).toEqual(new Set(["My brand"]));
    expect((await admin("DELETE", `/api/admin/icons/${b.id}`)).status).toBe(200);
    expect(iconPath(b.id)).toBeUndefined();
    expect((await admin("PATCH", `/api/admin/icons/${b.id}`, { label: "Gone" })).status).toBe(404);
    expect((await admin("PATCH", "/api/admin/icons/landmark", { label: "Not ours" })).status).toBe(404);
    expect((await admin("DELETE", "/api/admin/icons/collections", { collection: "My brand" })).status).toBe(200);
    expect((await admin("GET", "/api/admin/icons")).data.icons).toEqual([]);
    expect(iconPath(a.id)).toBeUndefined();
  });

  it("are chosen by the planner and drawn by the renderer: a solid icon filled, a line icon stroked", async () => {
    const { env, admin } = await setup();
    const { added: [helmet, clock] } = (await admin("POST", "/api/admin/icons", { collection: "History", icons: [{ name: "helmet.svg", svg: SOLID }, { name: "clock.svg", svg: LINE }] })).data;
    const words: CaptionWord[] = Array.from({ length: 30 }, (_, i) => ({ text: i === 9 ? "legion." : `word${i}`, start: i * 0.5, end: i * 0.5 + 0.4 }));
    const plan = { style: "classic", title: { text: "The lost legion", accent: "of Rome", icon: helmet.id }, steps: [], lists: [], terms: [{ text: "Legion", note: "Five thousand men", icon: "u-0000000000", full: false, from: 12, to: 18 }] };
    const items = acceptGraphics(plan, words, 0, 15);
    // The own icon is accepted like a built-in one; an id that looks like one but isn't there is dropped.
    expect(items.map((g: any) => g.icon)).toEqual([helmet.id, ""]);
    const graphics = graphicsSchema.parse({ items: [{ ...items[0] }, { kind: "term", start: 6, end: 9, text: "Hour", note: "", icon: clock.id }] });
    expect(graphicIcons(graphics)).toEqual([helmet.id, clock.id]);
    const draw = () => {
      let ass = emptyAss(1080, 1920);
      for (const scene of graphicScenes(graphics, 1080, 1920, (t) => t, 15)) ass = withItems(ass, scene.items, scene.start, scene.end);
      return ass.split("\n").filter((l) => l.startsWith("Dialogue:") && l.includes("\\an7") && l.includes("\\p1"));
    };
    const drawings = draw();
    const solid = drawings.filter((l) => l.includes("\\bord0")), lines = drawings.filter((l) => /\\bord[1-9]/.test(l) && l.includes("\\1a&HFF&"));
    expect(solid.length).toBeGreaterThan(0);
    expect(lines.length).toBeGreaterThan(0);
    // A solid icon's contours are drawn once (the ring: two squares of four lines); a line icon's strokes there and back.
    expect(solid[0].split("{\\p0}")[0].match(/ l /g)).toHaveLength(8);
    expect(iconStrokes(helmet.id)).toHaveLength(2);
    // An isolate that hasn't heard of the icons (another one took the upload) reads them before drawing.
    registerIcons([]);
    expect(draw().filter((l) => l.includes("\\bord0"))).toHaveLength(0);
    await knownIcons(env, graphicIcons(graphics));
    expect(draw().filter((l) => l.includes("\\bord0")).length).toBe(solid.length);
  });

  it("are simply absent on a database that hasn't had the migration yet", async () => {
    const { env, sqlite, admin, user } = await setup();
    sqlite.exec("DROP TABLE graphic_icons");
    expect((await user("GET", "/api/graphics/icons")).data).toEqual({ icons: [] });
    expect((await admin("GET", "/api/admin/icons")).data.icons).toEqual([]);
    const sent = await admin("POST", "/api/admin/icons", { collection: "History", icons: [{ name: "a.svg", svg: LINE }] });
    expect(sent.status).toBe(503);
    expect(sent.data.error).toMatch(/latest migration/);
    await knownIcons(env, ["u-0123456789"]);
    expect(hasIcon("landmark")).toBe(true);
  });
});
