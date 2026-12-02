// The icon library of the explainer graphics (shared/graphics.ts): the built-in icons (shared/icon-data.ts, made by
// scripts/build-icons.mjs from an open-source set) and the site's own collections, which an administrator uploads as
// SVG files (server/graphic-icons.ts) and which are registered here when they are loaded. An icon is path data on a
// 24 × 24 grid, absolute moves (M), lines (L) and cubic curves (C) only, either stroked (a line icon) or filled (a
// solid one). The browser draws it with a canvas path and the renderer as an ASS drawing, so both show the same.
import { builtInPaths, iconCategories, iconLibrary, type IconCategory } from "./icon-data";
import type { IconMode } from "./svg-icon";

export { iconCategories, iconLibrary, type IconCategory };
export type { IconMode };

/** An icon of the site's own collections. */
export type CustomIcon = { id: string; collection: string; label: string; mode: IconMode; path: string; active: boolean };
/** How an own icon's id is written: never the name of a built-in one. */
export const CUSTOM_ICON_ID = /^u-[0-9a-f]{10}$/;
let custom = new Map<string, CustomIcon>();
/** Makes the site's own icons known here (all of them: a hidden one is still drawn where it is already used). */
export function registerIcons(icons: readonly CustomIcon[]) {
  custom = new Map(icons.filter((i) => CUSTOM_ICON_ID.test(i.id)).map((i) => [i.id, i]));
  for (const id of parsed.keys()) if (CUSTOM_ICON_ID.test(id)) parsed.delete(id);
}
/** The site's own icons that can be chosen, by collection and name. */
export const customIcons = (): CustomIcon[] =>
  [...custom.values()].filter((i) => i.active).sort((a, b) => a.collection.localeCompare(b.collection) || a.label.localeCompare(b.label));

/** An icon's path data, or undefined for an id the library doesn't have. */
export const iconPath = (id: string | undefined | null): string | undefined => (!id ? undefined : Object.hasOwn(builtInPaths, id) ? builtInPaths[id] : custom.get(id)?.path);
/** Whether an icon is drawn as lines or as filled shapes (the built-in ones are all lines). */
export const iconMode = (id: string): IconMode => (Object.hasOwn(builtInPaths, id) ? "stroke" : custom.get(id)?.mode ?? "stroke");
/** Whether the library has an icon that can be chosen. */
export const hasIcon = (id: unknown): id is string => typeof id === "string" && (Object.hasOwn(builtInPaths, id) || custom.get(id)?.active === true);
/** What an icon shows, in words. */
export const iconLabel = (id: string): string | undefined => iconLibrary.find((i) => i.id === id)?.label ?? custom.get(id)?.label;

export type IconSegment = [number, number] | [number, number, number, number, number, number];
export type IconSubpath = { start: [number, number]; segments: IconSegment[] };
const parsed = new Map<string, IconSubpath[]>();
/** An icon's strokes or contours: each a start point and its lines ([x, y]) and curves ([c1x, c1y, c2x, c2y, x, y]). */
export function iconStrokes(id: string): IconSubpath[] {
  const known = parsed.get(id);
  if (known) return known;
  const out: IconSubpath[] = [];
  for (const m of (iconPath(id) ?? "").matchAll(/([MLC])([^MLC]*)/g)) {
    const n = m[2].trim().split(/\s+/).map(Number);
    if (m[1] === "M") out.push({ start: [n[0], n[1]], segments: [] });
    else out.at(-1)?.segments.push(n as IconSegment);
  }
  if (parsed.size > 1200) parsed.clear();
  parsed.set(id, out);
  return out;
}
