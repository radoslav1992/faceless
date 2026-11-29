import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../server/index";
import { PRODUCT_PAGES_PER_HOUR, readProductPage } from "../server/product-import";
import { call, signedIn, subscribe, testEnv } from "./helpers";

// A product read from its shop page for a product ad (server/product-import.ts): its name, description, price and
// photos from the page's structured data and link-preview tags; the photos kept as the person's uploads. Only public
// https hosts are fetched, on every redirect and for every photo.

afterEach(() => vi.unstubAllGlobals());

/** A JPEG's header with its size, then filler. */
function jpeg(width = 1200, height = 1200, filler = 400) {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9, ...new Uint8Array(filler)]);
}
/** The web as the Worker sees it: answers by URL, and records every request. */
function web(routes: Record<string, () => Response>) {
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: any = {}) => {
    seen.push(url);
    const route = routes[url];
    if (!route) throw new Error("unexpected " + url);
    expect(init.redirect).toBe("manual");
    return route();
  });
  return seen;
}
const page = (html: string) => () => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
const photo = (bytes: Uint8Array) => () => new Response(bytes.slice(), { headers: { "Content-Type": "image/jpeg" } });

const shop = `<!doctype html><html><head>
<title>Aqua Steel Bottle 750 ml &ndash; Northwind Shop</title>
<meta property="og:title" content="Aqua Steel Bottle &amp; Cap">
<meta property='og:image' content='/img/og.jpg'>
<meta name="description" content="A meta description.">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[
  {"@type":"WebSite","name":"Northwind Shop"},
  {"@type":"Product","name":"Aqua Steel Bottle 750&nbsp;ml","description":"<p>Keeps drinks <b>cold for 24 hours</b>.</p> Double&#45;walled steel.",
   "image":["https://cdn.northwind.shop/a.jpg",{"@type":"ImageObject","url":"//cdn.northwind.shop/b.jpg"},"/img/c.jpg","https://cdn.northwind.shop/a.jpg"],
   "offers":{"@type":"Offer","price":"29.90","priceCurrency":"EUR"}}
]}</script>
<script type="application/ld+json">{ not json }</script>
</head><body>…</body></html>`;

describe("a product's page", () => {
  it("is read from its structured data, then its link-preview tags, then its title", () => {
    const base = new URL("https://northwind.shop/products/aqua-steel");
    expect(readProductPage(shop, base)).toEqual({
      name: "Aqua Steel Bottle 750 ml",
      description: "Keeps drinks cold for 24 hours. Double-walled steel.",
      price: "29.90 EUR",
      // The product's own pictures first, each once, made whole against the page; then the link preview's.
      images: ["https://cdn.northwind.shop/a.jpg", "https://cdn.northwind.shop/b.jpg", "https://northwind.shop/img/c.jpg", "https://northwind.shop/img/og.jpg"],
    });
    // Without structured data: the link preview's title, words, price and pictures (http made https).
    const preview = `<meta content="Lavender Soap" property="og:title"><meta property="og:description" content="Handmade in a small workshop.">
      <meta property="product:price:amount" content="6,50"><meta property="product:price:currency" content="BGN">
      <meta property="og:image" content="http://soap.example.org/1.png"><meta name="twitter:image" content="https://soap.example.org/2.png">`;
    expect(readProductPage(preview, base)).toEqual({
      name: "Lavender Soap", description: "Handmade in a small workshop.", price: "6,50 BGN",
      images: ["https://soap.example.org/1.png", "https://soap.example.org/2.png"],
    });
    // A product group names the product once for its variants; an offer list gives its lowest price.
    const group = `<script type="application/ld+json">[{"@type":"ProductGroup","name":"Wool Socks","image":"https://x.shop/s.jpg","hasVariant":[{"@type":"Product","name":"Wool Socks, red"}],
      "offers":{"@type":"AggregateOffer","lowPrice":9,"priceCurrency":"USD"}}]</script>`;
    expect(readProductPage(group, base)).toMatchObject({ name: "Wool Socks", price: "9 USD", images: ["https://x.shop/s.jpg"] });
    // Only a title: a name, and nothing else.
    expect(readProductPage("<title> Just a page </title><script>alert('<b>')</script>", base)).toEqual({ name: "Just a page", description: "", price: "", images: [] });
    // Pictures that are not web addresses are passed over.
    expect(readProductPage(`<meta property="og:image" content="data:image/png;base64,AAAA"><meta property="og:image" content="javascript:alert(1)">`, base).images).toEqual([]);
  });

  it("gives the ad's form its name, words and photos, kept as the person's uploads", async () => {
    const { env, sqlite } = testEnv({ MEDIA_ENABLED: "true" });
    const user = signedIn(sqlite);
    subscribe(sqlite, user.id, "starter");
    await call(worker, env, "GET", "/api/auth/me", undefined, user.cookie);
    const read = (url: string) => call(worker, env, "POST", "/api/media/product", { url }, user.cookie);
    const seen = web({
      "https://northwind.shop/p/aqua": () => new Response(null, { status: 302, headers: { Location: "/products/aqua-steel" } }),
      "https://northwind.shop/products/aqua-steel": page(shop),
      "https://cdn.northwind.shop/a.jpg": photo(jpeg()),
      // A logo (too small), a page where a picture should be, and a missing file are passed over.
      "https://cdn.northwind.shop/b.jpg": photo(jpeg(120, 120)),
      "https://northwind.shop/img/c.jpg": page("<html>Not found</html>"),
      "https://northwind.shop/img/og.jpg": photo(jpeg(1000, 800)),
    });
    const r = await read("https://northwind.shop/p/aqua");
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ name: "Aqua Steel Bottle 750 ml", description: "Keeps drinks cold for 24 hours. Double-walled steel.", price: "29.90 EUR", site: "northwind.shop" });
    expect(r.data.photos).toHaveLength(2);
    expect(seen).toEqual(["https://northwind.shop/p/aqua", "https://northwind.shop/products/aqua-steel", "https://cdn.northwind.shop/a.jpg", "https://cdn.northwind.shop/b.jpg", "https://northwind.shop/img/c.jpg", "https://northwind.shop/img/og.jpg"]);
    // The photos are the person's uploads: ready pictures with their sizes, in their files, usable in an ad.
    const files = (await call(worker, env, "GET", "/api/media?type=image", undefined, user.cookie)).data.assets;
    expect(files.map((a: any) => [a.name, a.mime, a.status, a.width, a.height]).sort()).toEqual([
      ["Aqua Steel Bottle 750 ml 1", "image/jpeg", "ready", 1200, 1200],
      ["Aqua Steel Bottle 750 ml 4", "image/jpeg", "ready", 1000, 800],
    ]);
    expect(new Set(files.map((a: any) => a.id))).toEqual(new Set(r.data.photos));
    expect((await env.MEDIA.get(`media/${user.id}/${r.data.photos[0]}.jpg`))).toBeTruthy();
    // Another person can't open them.
    const other = signedIn(sqlite, "other@example.com");
    expect((await call(worker, env, "GET", `/api/media/${r.data.photos[0]}/file`, undefined, other.cookie)).status).toBe(404);
  });

  it("opens only public https pages, and says so in plain words when a page can't be read", async () => {
    const { env, sqlite } = testEnv({ MEDIA_ENABLED: "true" });
    const user = signedIn(sqlite);
    await call(worker, env, "GET", "/api/auth/me", undefined, user.cookie);
    const read = (url: string) => call(worker, env, "POST", "/api/media/product", { url }, user.cookie);
    const seen = web({
      "https://shop.example.org/gone": () => new Response("Forbidden", { status: 403 }),
      "https://shop.example.org/file.pdf": () => new Response("%PDF", { headers: { "Content-Type": "application/pdf" } }),
      "https://shop.example.org/empty": page("<html><head></head><body>Loading…</body></html>"),
      "https://shop.example.org/inside": () => new Response(null, { status: 302, headers: { Location: "https://10.0.0.5/admin" } }),
      "https://shop.example.org/words": page(`<title>Clay Mug</title><meta property="og:image" content="https://169.254.169.254/latest/meta-data">`),
    });
    // Never an address, a local name, plain http or this site: nothing is fetched for them.
    for (const url of ["http://shop.example.org/p", "https://127.0.0.1/p", "https://localhost/p", "https://router.local/p", "ftp://shop.example.org/p", "not a link"])
      expect((await read(url)).status).toBe(400);
    expect(seen).toEqual([]);
    expect((await read("https://www.instagram.com/p/abc")).data.error).toBe("That is a page of Instagram, not a shop's product page. Paste the link of the product's own page, or add its photos yourself.");
    // A page that refuses us, a file that is no page, a page with no product in it: said, and the photos are the owner's to add.
    expect(await read("https://shop.example.org/gone")).toMatchObject({ status: 422, data: { error: "This page couldn't be opened from our servers. Add the product's photos and description yourself." } });
    expect((await read("https://shop.example.org/file.pdf")).status).toBe(422);
    expect(await read("https://shop.example.org/empty")).toMatchObject({ status: 422, data: { error: "We couldn't find a product on this page. Add its photos and description yourself." } });
    // A redirect to an address inside a network is not followed, and a picture at one is not fetched.
    expect((await read("https://shop.example.org/inside")).status).toBe(400);
    const words = await read("https://shop.example.org/words");
    expect(words.data).toMatchObject({ name: "Clay Mug", photos: [] });
    expect(seen.some((u) => u.includes("10.0.0.5") || u.includes("169.254"))).toBe(false);
    // So many pages an hour, and no more.
    web({ "https://shop.example.org/words": page("<title>Clay Mug</title>") });
    let last = 200;
    for (let n = 0; n < PRODUCT_PAGES_PER_HOUR; n++) last = (await read("https://shop.example.org/words")).status;
    expect(last).toBe(429);
  });
});
