import { HTTPException } from "hono/http-exception";
import type { DbUser, Env } from "./types";
import { MB, now, uid } from "./types";
import { siteUrl } from "./config";
import { dbFailure } from "./db";
import { hit } from "./security";
import { extOf, imageFits, imageInfo, mediaKey } from "./storage";
import { requireVerified } from "./videos";
import { checkedUrl, PlatformLink } from "./imports";
import { PRODUCT } from "../shared/brand";
import { PRODUCT_PHOTOS_MAX } from "../shared/ad";

// A product from its shop page, for a product ad (shared/ad.ts): the owner pastes the page's link, and its name, its
// description, its price and up to four of its photos are read from it. The photos become the owner's uploads, as if
// they had uploaded them. Read from what shops publish for search engines and link previews: the page's structured
// data (JSON-LD `Product`), then its Open Graph tags, then its title. A page that draws itself in the browser, or one
// that refuses automatic visitors, can't be read: the owner adds the photos themselves.
//
// Only public https hosts are fetched (server/imports.ts `checkedUrl`: no addresses, no local names, never this
// site), on every redirect and for every photo too, with a limit on what is read.

/** Pages read per person and hour. */
export const PRODUCT_PAGES_PER_HOUR = 20;
const PAGE_MAX = 3 * MB, PHOTO_MAX = 12 * MB, REDIRECTS = 5, PAGE_MS = 12000, PHOTO_MS = 12000;
/** Photos tried, to find the four to keep (a logo or a placeholder among them is passed over). */
const CANDIDATES = 10;
/** A product's photo is at least this many pixels on its shorter side: smaller is an icon. */
const PHOTO_MIN = 240;

export type ProductPage = { name: string; description: string; price: string; images: string[] };

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Text out of HTML: no tags, entities read, spaces tidied. */
function plain(text: unknown, max: number) {
  return String(text ?? "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] !== "#") return entities[code.toLowerCase()] ?? whole;
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 31 && n < 0x10ffff ? String.fromCodePoint(n) : " ";
    })
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s{2,}/g, " ")
    // (A tag before a full stop leaves a space there.)
    .replace(/ ([.,;:!?])/g, "$1")
    .trim()
    .slice(0, max);
}
/** An attribute of a tag, whatever its quotes. */
function attribute(tag: string, name: string) {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? m[1] ?? m[2] ?? m[3] ?? "" : "";
}
/** Every value of a `<meta>` tag named so (by `property` or `name`), in the page's order. */
function metas(html: string, key: string) {
  const out: string[] = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if ((attribute(tag, "property") || attribute(tag, "name")).toLowerCase() === key) {
      const value = attribute(tag, "content");
      if (value) out.push(value);
    }
  }
  return out;
}
/** The pictures a structured-data `image` names: an address, a list of them, or objects with a `url`. */
function images(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(images);
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return images(o.url ?? o.contentUrl ?? o["@id"]);
  }
  return [];
}
/** The products in a page's structured data, wherever they are nested (`@graph`, a list, a product group's variants). */
function products(value: unknown, depth = 0): Record<string, unknown>[] {
  if (!value || typeof value !== "object" || depth > 6) return [];
  if (Array.isArray(value)) return value.flatMap((v) => products(v, depth + 1));
  const o = value as Record<string, unknown>;
  const types = [o["@type"]].flat().map((t) => String(t).toLowerCase());
  const own = types.some((t) => t === "product" || t === "productgroup" || t.endsWith("/product")) ? [o] : [];
  return [...own, ...products(o["@graph"], depth + 1), ...products(o.mainEntity, depth + 1), ...products(o.hasVariant, depth + 1)];
}
/** A price as the page gives it: an offer's (or the lowest of several), with its currency. */
function priceOf(offers: unknown): string {
  for (const o of [offers].flat()) {
    if (!o || typeof o !== "object") continue;
    const offer = o as Record<string, unknown>;
    const spec = (offer.priceSpecification && typeof offer.priceSpecification === "object" ? [offer.priceSpecification].flat()[0] : {}) as Record<string, unknown>;
    const amount = offer.price ?? offer.lowPrice ?? spec.price;
    const currency = offer.priceCurrency ?? spec.priceCurrency;
    if (amount !== undefined && amount !== null && /^\d[\d.,\s]*$/.test(String(amount).trim())) return plain(`${String(amount).trim()} ${typeof currency === "string" ? currency : ""}`, 30);
  }
  return "";
}
/**
 * What a shop page says about its product: the structured data first (what shops give search engines), then the
 * link-preview tags, then the title. Addresses of pictures are made whole against the page's own.
 */
export function readProductPage(html: string, base: URL): ProductPage {
  const found: Record<string, unknown>[] = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { found.push(...products(JSON.parse(m[1].trim()))); } catch { /* not JSON: passed over */ }
  }
  // The one that says most (a product group names the product; its variants repeat it).
  const p = found.sort((a, b) => Number(!!b.name) + images(b.image).length - (Number(!!a.name) + images(a.image).length))[0] ?? {};
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const name = plain(p.name, 80) || plain(metas(html, "og:title")[0], 80) || plain(title, 80);
  const description = plain(p.description, 700) || plain(metas(html, "og:description")[0], 700) || plain(metas(html, "description")[0], 700);
  const amount = metas(html, "product:price:amount")[0] || metas(html, "og:price:amount")[0];
  const price = priceOf(p.offers) || (amount && /^\d[\d.,\s]*$/.test(amount.trim()) ? plain(`${amount.trim()} ${metas(html, "product:price:currency")[0] || metas(html, "og:price:currency")[0] || ""}`, 30) : "");
  const wanted = [...images(p.image), ...metas(html, "og:image:secure_url"), ...metas(html, "og:image"), ...metas(html, "twitter:image"), ...metas(html, "twitter:image:src")];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of wanted) {
    let url: URL;
    try { url = new URL(plain(raw, 2000), base); } catch { continue; }
    if (url.protocol === "http:") url.protocol = "https:";
    if (url.protocol !== "https:" || seen.has(url.href)) continue;
    seen.add(url.href);
    list.push(url.href);
  }
  return { name, description, price, images: list.slice(0, CANDIDATES) };
}

/** Opens a public address, following at most five redirects; every hop must pass `checkedUrl`. */
async function open(e: Env, href: string, accept: string, signal: AbortSignal): Promise<{ response: Response; url: URL }> {
  let url = checkedUrl(e, href);
  for (let hop = 0; hop <= REDIRECTS; hop++) {
    const response = await fetch(url.href, {
      redirect: "manual", signal,
      headers: { Accept: accept, "Accept-Language": "en,bg;q=0.8", "User-Agent": `Mozilla/5.0 (compatible; ${PRODUCT.name} product import; +${siteUrl(e)})` },
    });
    if (response.status < 300 || response.status >= 400) {
      if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error("PAGE_FAILED"); }
      return { response, url };
    }
    const next = response.headers.get("Location");
    await response.body?.cancel();
    if (!next) throw new Error("PAGE_FAILED");
    url = checkedUrl(e, new URL(next, url).href);
  }
  throw new Error("PAGE_FAILED");
}
/** A response's body up to `limit` bytes; when it is longer, null, or with `cut` what the limit holds of it. */
async function bytesOf(response: Response, limit: number, cut = false): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("Content-Length"));
  if (declared > limit && !cut) { await response.body?.cancel(); return null; }
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      await reader.cancel();
      if (!cut) return null;
      chunks.push(value.subarray(0, limit - size));
      size = limit;
      break;
    }
    size += value.length;
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return all;
}

const failures: Record<string, [number, string]> = {
  LINK_INVALID: [400, "Paste the link of the product's page, starting with https://."],
  LINK_PRIVATE: [400, "This link can't be reached from our servers. Use the public page of the product."],
  PAGE_FAILED: [422, "This page couldn't be opened from our servers. Add the product's photos and description yourself."],
  PAGE_EMPTY: [422, "We couldn't find a product on this page. Add its photos and description yourself."],
};

export type ImportedProduct = { name: string; description: string; price: string; photos: string[]; site: string };
/**
 * Reads a product from its page and keeps its photos (up to four) as the person's uploads. The name, the description
 * and the price are returned for the ad's form; a page with no photo that can be kept still gives its words.
 */
export async function importProduct(env: Env, user: DbUser, raw: string): Promise<ImportedProduct> {
  requireVerified(user);
  if ((await hit(env, "product-import", 3600, user.id)) > PRODUCT_PAGES_PER_HOUR) throw new HTTPException(429, { message: "That's a lot of pages for one hour. Try again later." });
  let page: ProductPage, site: string;
  try {
    const { response, url } = await open(env, raw, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", AbortSignal.timeout(PAGE_MS));
    if (!/^(text\/html|application\/xhtml)/i.test(response.headers.get("Content-Type") || "")) { await response.body?.cancel(); throw new Error("PAGE_FAILED"); }
    const body = await bytesOf(response, PAGE_MAX, true);
    // A page longer than the limit is read as far as the limit goes: what is looked for is in its head.
    page = readProductPage(new TextDecoder().decode(body ?? new Uint8Array()), url);
    site = url.hostname.replace(/^www\./, "");
  } catch (e) {
    if (e instanceof PlatformLink) throw new HTTPException(400, { message: `That is a page of ${e.platform}, not a shop's product page. Paste the link of the product's own page, or add its photos yourself.` });
    const [status, message] = failures[(e as Error)?.message] ?? failures.PAGE_FAILED;
    throw new HTTPException(status as 400, { message });
  }
  if (!page.name && !page.images.length) throw new HTTPException(422, { message: failures.PAGE_EMPTY[1] });
  const photos: string[] = [];
  for (const [n, href] of page.images.entries()) {
    if (photos.length >= PRODUCT_PHOTOS_MAX) break;
    try {
      const { response } = await open(env, href, "image/jpeg,image/png,image/webp;q=0.9", AbortSignal.timeout(PHOTO_MS));
      const bytes = await bytesOf(response, PHOTO_MAX);
      const info = bytes && imageInfo(bytes.subarray(0, 64 * 1024));
      if (!bytes || !info || !imageFits(info) || Math.min(info.width, info.height) < PHOTO_MIN) continue;
      const id = uid(), key = mediaKey(user.id, id, extOf(info.mime)), t = now();
      // Kept as an upload of the person's own, counted in their storage (a full storage ends the import with what it has).
      try {
        await env.DB.prepare("INSERT INTO media_assets(id,user_id,kind,name,object_key,mime,bytes,width,height,status,meta,created_at,updated_at) VALUES (?,?,'upload',?,?,?,?,?,?,'ready',?,?,?)")
          .bind(id, user.id, `${page.name || site} ${n + 1}`.slice(0, 160), key, info.mime, bytes.length, info.width, info.height, JSON.stringify({ product: { site } }), t, t).run();
      } catch (e) {
        if (photos.length) break;
        dbFailure(e);
      }
      await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: info.mime } });
      photos.push(id);
    } catch (e) {
      if (e instanceof HTTPException) throw e;
      // A photo that can't be fetched or read is passed over.
    }
  }
  return { name: page.name, description: page.description, price: page.price, photos, site };
}
