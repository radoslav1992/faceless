// The site's own icons for the explainer graphics (shared/icons.ts): an administrator uploads SVG files into named
// collections (Admin → Icons); each is read into plain path data on the library's 24-unit grid (shared/svg-icon.ts:
// geometry only, one colour, the file itself is not kept) and offered beside the built-in icons, in the icon library
// people choose from and to the planner (server/graphics.ts). A hidden icon is no longer offered but is still drawn
// in the videos that have it; a deleted one is drawn nowhere.
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { App, Env } from "./types";
import { now } from "./types";
import { plainText } from "../shared/story";
import { CUSTOM_ICON_ID, iconPath, registerIcons, type CustomIcon } from "../shared/icons";
import { isIconPath, svgIcon, SVG_MAX } from "../shared/svg-icon";

/** Own icons a site can have: each is sent to the browser whole and named to the planner. */
export const CUSTOM_ICONS_MAX = 600;
/** Files one upload takes. */
export const ICON_UPLOAD_MAX = 60;
type Row = { id: string; collection: string; label: string; mode: string; path: string; active: number; created_at: number };
const view = (r: Row): CustomIcon => ({ id: r.id, collection: r.collection, label: r.label, mode: r.mode === "fill" ? "fill" : "stroke", path: r.path, active: !!r.active });
/** Before the table is there (a site whose database hasn't had the migration yet) there are only built-in icons. */
const missingTable = (e: unknown) => /no such table/i.test(String((e as Error)?.message || e));
async function rows(env: Env): Promise<Row[]> {
  try {
    return (await env.DB.prepare("SELECT * FROM graphic_icons ORDER BY collection, label, id LIMIT 1000").all<Row>()).results;
  } catch (e) {
    if (missingTable(e)) return [];
    throw e;
  }
}
// What this isolate last read, and when: the planner and the renderer need the icons at hand, not a query each time.
let read: { db: unknown; at: number } | null = null;
const FRESH_MS = 60_000;
/**
 * Makes the site's own icons known to the library (shared/icons.ts registerIcons): call before planning graphics or
 * drawing them. Read again after a minute, or at once with `fresh` (after a change, or for an icon not known yet).
 */
export async function loadIcons(env: Env): Promise<CustomIcon[]> {
  const all = (await rows(env)).map(view).filter((i) => isIconPath(i.path));
  registerIcons(all);
  read = { db: env.DB, at: Date.now() };
  return all;
}
/**
 * As loadIcons, without asking the database when it was asked within the last minute. `used`: the icons about to be
 * drawn; one that isn't known yet (uploaded a moment ago, elsewhere) has them read again.
 */
export async function knownIcons(env: Env, used: string[] = []) {
  const recent = read && read.db === env.DB && Date.now() - read.at <= FRESH_MS;
  if (recent && used.every((id) => !CUSTOM_ICON_ID.test(id) || iconPath(id))) return;
  await loadIcons(env);
}

/** The icon library's own part, for the signed-in: every own icon with its shape (the built-in ones are in the app). */
export const graphicIcons = new Hono<App>();
graphicIcons.get("/", async (c) => c.json({ icons: await loadIcons(c.env) }));

const name = (max: number) => z.string().transform((s) => plainText(s, max)).pipe(z.string().min(1, "Give it a name.").max(max));
const uploadSchema = z.object({
  collection: name(40),
  icons: z.array(z.object({ name: z.string().max(200), svg: z.string().max(SVG_MAX, "The file is too large for an icon.") })).min(1, "Choose SVG files.").max(ICON_UPLOAD_MAX, `Up to ${ICON_UPLOAD_MAX} files at a time.`),
});
/** "roman-helmet_2.svg" → "Roman helmet 2" */
export function labelOf(file: string) {
  const words = plainText(file.replace(/\.svg$/i, "").replace(/[-_.]+/g, " "), 48);
  return words ? words[0].toLocaleUpperCase() + words.slice(1) : "Icon";
}
const iconId = () => `u-${Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** Admin → Icons. */
export const adminIcons = new Hono<App>();
adminIcons.get("/", async (c) => c.json({ icons: await loadIcons(c.env), max: CUSTOM_ICONS_MAX }));
/**
 * Adds SVG files to a collection (new, or one that exists). Each file is one icon, named after the file; a file that
 * can't be read as an icon is reported by name and the rest are added.
 */
adminIcons.post("/", async (c) => {
  const d = uploadSchema.parse(await c.req.json());
  let have: number;
  try {
    have = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM graphic_icons").first<{ n: number }>())?.n ?? 0;
  } catch (e) {
    if (missingTable(e)) throw new HTTPException(503, { message: "The database isn't ready for own icons yet: apply the latest migration (Actions → Migrate), then try again." });
    throw e;
  }
  const added: CustomIcon[] = [], failed: { name: string; error: string }[] = [], inserts = [];
  for (const file of d.icons) {
    // The file's name as it is said back: one line of plain characters.
    const fileName = [...file.name].filter((ch) => ch >= " " && ch !== "<" && ch !== ">").join("").trim().slice(0, 80) || "icon.svg";
    if (have + added.length >= CUSTOM_ICONS_MAX) { failed.push({ name: fileName, error: `The library holds up to ${CUSTOM_ICONS_MAX} own icons.` }); continue; }
    const result = svgIcon(file.svg);
    if ("error" in result) { failed.push({ name: fileName, error: result.error }); continue; }
    const icon: CustomIcon = { id: iconId(), collection: d.collection, label: labelOf(fileName), mode: result.icon.mode, path: result.icon.d, active: true };
    added.push(icon);
    inserts.push(c.env.DB.prepare("INSERT INTO graphic_icons (id,collection,label,mode,path,active,created_at) VALUES (?,?,?,?,?,1,?)").bind(icon.id, icon.collection, icon.label, icon.mode, icon.path, now()));
  }
  if (inserts.length) await c.env.DB.batch(inserts);
  await loadIcons(c.env);
  return c.json({ added, failed });
});
/** Renames a collection (every icon of it moves to the new name). */
adminIcons.patch("/collections", async (c) => {
  const d = z.object({ from: z.string().min(1).max(60), to: name(40) }).parse(await c.req.json());
  await c.env.DB.prepare("UPDATE graphic_icons SET collection=? WHERE collection=?").bind(d.to, d.from).run();
  await loadIcons(c.env);
  return c.json({ ok: true });
});
/** Deletes a collection with its icons: videos that show them are drawn without from then on. */
adminIcons.delete("/collections", async (c) => {
  const d = z.object({ collection: z.string().min(1).max(60) }).parse(await c.req.json());
  await c.env.DB.prepare("DELETE FROM graphic_icons WHERE collection=?").bind(d.collection).run();
  await loadIcons(c.env);
  return c.json({ ok: true });
});
const own = (id: string) => { if (!CUSTOM_ICON_ID.test(id)) throw new HTTPException(404, { message: "Not found." }); return id; };
/** Changes what an icon is called (what people search and the planner reads), its collection, or whether it is offered. */
adminIcons.patch("/:id", async (c) => {
  const d = z.object({ label: name(48).optional(), collection: name(40).optional(), active: z.boolean().optional() }).parse(await c.req.json());
  const id = own(c.req.param("id")), sets: string[] = [], args: unknown[] = [];
  if (d.label !== undefined) { sets.push("label=?"); args.push(d.label); }
  if (d.collection !== undefined) { sets.push("collection=?"); args.push(d.collection); }
  if (d.active !== undefined) { sets.push("active=?"); args.push(d.active ? 1 : 0); }
  if (sets.length) {
    const done = await c.env.DB.prepare(`UPDATE graphic_icons SET ${sets.join(",")} WHERE id=?`).bind(...args, id).run();
    if (!done.meta.changes) throw new HTTPException(404, { message: "Not found." });
  }
  await loadIcons(c.env);
  return c.json({ ok: true });
});
adminIcons.delete("/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM graphic_icons WHERE id=?").bind(own(c.req.param("id"))).run();
  await loadIcons(c.env);
  return c.json({ ok: true });
});
