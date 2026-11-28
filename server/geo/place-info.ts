// What's shown about one place in the map's place panel: what OpenStreetMap says about it (opening hours, phone,
// website: from Nominatim by its id), and, when pictures from Wikimedia are switched on in Settings, a few words about
// it from Wikipedia, its picture, and photos taken right there from Wikimedia Commons. The article is the one the place
// itself names in OpenStreetMap (its wikipedia or wikidata tag), so it's never about something else; without one, the
// place is looked for by name, as carefully as for the trip preview (wiki-photos.ts). Only pictures from Commons (freely
// licensed), each with its author and licence. Kept for half an hour.
import type { GeoHit, PlaceInfo, PlacePicture } from "../../shared/types";
import { USER_AGENT } from "../config";
import { lookupPlaces, openAt } from "./area-search";
import { photon } from "./providers";
import { LANGS, NOT_A_PHOTO, placePictures, plain } from "./wiki-photos";

export interface PlaceAsk {
  id?: string; name: string; lat: number; lng: number; cc?: string; city?: string;
  /** Known only by name and spot (a stop of the plan, a saved place): the OpenStreetMap place of that name there is
   *  looked for. Not for a spot taken as its neighbourhood or town, whose name some shop there may share. */
  find?: boolean;
  /** The spot taken as the neighbourhood or town it's in: about that, not about the very spot (no photos taken there). */
  wide?: boolean;
  /** How far from the point its article may say it is (a country's name on the map is far from where Wikipedia puts it). */
  km?: number;
}

async function mw(host: string, params: Record<string, string>): Promise<any> {
  const res = await fetch(`https://${host}/w/api.php?${new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...params })}`, {
    headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`${host} answered ${res.status}`);
  return res.json();
}
const text = (html: unknown) => String(html || "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const photo = (file: string) => /\.(jpe?g|png|webp)$/i.test(file) && !NOT_A_PHOTO.test(file);

/** A Commons page's picture with its author and licence (null when it isn't a usable photo). */
function picture(page: any, title: string): PlacePicture | null {
  const info = page?.imageinfo?.[0], meta = info?.extmetadata || {};
  if (!info?.thumburl || !/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(info.thumburl) || !photo(String(page.title || ""))) return null;
  return {
    url: String(info.thumburl).split("?")[0], page: String(info.descriptionurl || ""), title,
    author: text(meta.Artist?.value).slice(0, 80), licence: text(meta.LicenseShortName?.value).slice(0, 40),
  };
}
const INFO = { prop: "imageinfo", iiprop: "url|extmetadata", iiextmetadatafilter: "Artist|LicenseShortName|ImageDescription" };

/** Commons files by name, as pictures 960 px wide. */
async function commonsFiles(files: string[], title: string): Promise<PlacePicture[]> {
  const names = [...new Set(files.map((f) => f.replace(/^(File|Image):/i, "").trim()).filter(photo))].slice(0, 6);
  if (!names.length) return [];
  const got = await mw("commons.wikimedia.org", { titles: names.map((n) => `File:${n}`).join("|"), ...INFO, iiurlwidth: "960" });
  // (In the order asked for: the article's own picture first.)
  const order = (t: string) => { const i = names.findIndex((n) => n.replace(/_/g, " ") === String(t).replace(/^File:/, "")); return i < 0 ? 99 : i; };
  return ((got.query?.pages || []) as any[]).sort((x, y) => order(x.title) - order(y.title)).map((p) => picture(p, title)).filter((p): p is PlacePicture => !!p);
}

/** Photos taken within `metres` of the spot, from Commons (each with what it shows as its title). */
async function photosNear(lat: number, lng: number, metres: number): Promise<PlacePicture[]> {
  const got = await mw("commons.wikimedia.org", {
    generator: "geosearch", ggsnamespace: "6", ggscoord: `${lat}|${lng}`, ggsradius: String(metres), ggslimit: "20", ...INFO, iiurlwidth: "640",
  });
  return ((got.query?.pages || []) as any[]).sort((a, b) => (a.index || 0) - (b.index || 0))
    .map((p) => picture(p, text(p.imageinfo?.[0]?.extmetadata?.ImageDescription?.value).slice(0, 120) || String(p.title || "").replace(/^File:|\.\w+$/g, "")))
    .filter((p): p is PlacePicture => !!p);
}

/** The Wikipedia article a place names: from its wikipedia tag ("de:Rathaus"), else its wikidata item's (English first,
 *  then the country's own). With the item's own picture, where it has one. */
async function articleOf(tags: Record<string, string>): Promise<{ lang: string; title: string; file?: string } | null> {
  const tag = String(tags.wikipedia || "").match(/^([a-z-]{2,12}):(.+)$/);
  const item = /^Q\d+$/.test(tags.wikidata || "") ? tags.wikidata : "";
  if (!item) return tag ? { lang: tag[1], title: tag[2] } : null;
  try {
    const got = await mw("www.wikidata.org", { action: "wbgetentities", ids: item, props: "sitelinks|claims" });
    const e = got.entities?.[item], links = e?.sitelinks || {};
    const file = e?.claims?.P18?.[0]?.mainsnak?.datavalue?.value as string | undefined;
    const site = links.enwiki ? "enwiki" : tag && links[`${tag[1]}wiki`] ? `${tag[1]}wiki` : Object.keys(links).find((k) => /^[a-z]{2,3}wiki$/.test(k));
    if (site) return { lang: site.replace(/wiki$/, ""), title: String(links[site].title), file };
    return tag ? { lang: tag[1], title: tag[2], file } : file ? { lang: "", title: "", file } : null;
  } catch { return tag ? { lang: tag[1], title: tag[2] } : null; }
}

/** A Wikidata item's pictures: its image, then its page banner (Commons file names). */
async function itemPictures(item: string): Promise<string[]> {
  try {
    const got = await mw("www.wikidata.org", { action: "wbgetentities", ids: item, props: "claims" });
    const claims = got.entities?.[item]?.claims || {};
    return ["P18", "P948"].flatMap((p) => ((claims[p] || []) as any[]).map((c) => String(c.mainsnak?.datavalue?.value || ""))).filter(Boolean).slice(0, 4);
  } catch { return []; }
}

/** A few words about the article's subject (in English where there's an English article), and its picture's file.
 *  `near`: the article only counts when it says where its subject is, and that's within so many km of the point (for an
 *  article found by its title alone: "Lisbon" is the city there, an "Old Town" without a place is not this one). */
async function summary(lang: string, title: string, near?: { lat: number; lng: number; km: number }): Promise<{ about?: PlaceInfo["about"]; file?: string; item?: string }> {
  const ask = (l: string, t: string) => mw(`${l}.wikipedia.org`, {
    titles: t, redirects: "1", prop: "extracts|pageimages|info|langlinks|coordinates|description|pageprops", ppprop: "wikibase_item", exintro: "1", explaintext: "1", exsentences: "3", piprop: "name", inprop: "url", lllang: "en",
  }).then((got) => got.query?.pages?.[0]);
  let page = await ask(lang, title);
  if (!page || page.missing) return {};
  if (near) {
    const c = page.coordinates?.[0];
    if (!c || Math.hypot(c.lat - near.lat, (c.lon - near.lng) * Math.cos((near.lat * Math.PI) / 180)) * 111.2 > near.km) return {};
  }
  const file = page.pageimage as string | undefined, item = /^Q\d+$/.test(String(page.pageprops?.wikibase_item || "")) ? String(page.pageprops.wikibase_item) : undefined;
  const en = lang !== "en" ? page.langlinks?.[0]?.title : "";
  if (en) { const english = await ask("en", String(en)).catch(() => null); if (english && !english.missing && english.extract) page = english; }
  // (Without how it's said and written elsewhere: "The Eiffel Tower ( EYE-fəl; French: Tour Eiffel [tuʁ ɛfɛl] ) is…".)
  const words = String(page.extract || "").replace(/\s+/g, " ").replace(/^([^.(]{0,80}?)\s*\((?:[^()]|\([^()]*\))*\)/, "$1").replace(/\s+([,.;])/g, "$1").trim();
  const desc = String(page.description || "").trim();
  return { file, item, ...(words ? { about: { text: words.length > 420 ? `${words.slice(0, 400).replace(/\s+\S*$/, "")}…` : words, url: String(page.fullurl || ""), title: String(page.title || title), ...(desc && desc.length < 90 ? { desc } : {}) } } : {}) };
}

/** The OpenStreetMap object a place known only by its name and spot is (a stop of the plan, a saved place): the one of
 *  that name right there, so its opening hours and website can be shown. "" when there's none that surely is it. */
async function idOf(a: PlaceAsk): Promise<string> {
  const name = plain(a.name.replace(/\s*\([^)]*\)/g, ""));
  if (name.length < 3) return "";
  try {
    const found = await photon(new URLSearchParams({ q: a.name.replace(/\s*\([^)]*\)/g, "").trim(), limit: "8", lang: "en",
      // (Only what's right there: asked without, the world's other places of that name come first.)
      bbox: [a.lng - 0.006, a.lat - 0.004, a.lng + 0.006, a.lat + 0.004].map((x) => x.toFixed(5)).join(",") }));
    const near = (f: any) => Math.hypot(f.geometry.coordinates[1] - a.lat, (f.geometry.coordinates[0] - a.lng) * Math.cos((a.lat * Math.PI) / 180)) * 111.2;
    const hit = found.find((f) => f.properties?.osm_type && f.properties.osm_id && near(f) < 0.3 && (() => { const n = plain(String(f.properties.name || "")); return !!n && (n === name || (n.length > 4 && name.includes(n)) || (name.length > 4 && n.includes(name))); })());
    return hit ? `${hit.properties.osm_type}${hit.properties.osm_id}` : "";
  } catch { return ""; }
}

/** The weather right now around a point (from Open-Meteo, kept 10 minutes), and the time on the clock there. */
const weather = new Map<string, { at: number; temp: number; code: number; zone: string }>();
async function nowAt(lat: number, lng: number): Promise<PlaceInfo["now"]> {
  const key = `${lat.toFixed(1)},${lng.toFixed(1)}`;
  let w = weather.get(key);
  if (!w || Date.now() - w.at > 10 * 60_000) {
    try {
      const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}&current=temperature_2m,weather_code&timezone=auto`,
        { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(6000) });
      const got = res.ok ? (await res.json()) as any : null;
      if (typeof got?.current?.temperature_2m !== "number" || !got.timezone) return undefined;
      w = { at: Date.now(), temp: got.current.temperature_2m, code: Number(got.current.weather_code) || 0, zone: String(got.timezone) };
      weather.set(key, w);
      if (weather.size > 300) weather.delete(weather.keys().next().value!);
    } catch { return undefined; }
  }
  try { return { time: new Date().toLocaleTimeString("en-GB", { timeZone: w.zone, hour: "2-digit", minute: "2-digit" }), temp: w.temp, code: w.code }; }
  catch { return undefined; }
}

const cache = new Map<string, { at: number; info: PlaceInfo }>();

export async function placeInfo(a: PlaceAsk, pictures: boolean): Promise<PlaceInfo> {
  const key = `${pictures ? 1 : 0}${a.find ? "f" : ""}${a.wide ? "w" : ""}|${a.id || ""}|${a.name.toLowerCase()}|${a.lat.toFixed(4)},${a.lng.toFixed(4)}`;
  const kept = cache.get(key);
  // (What changes by the minute is worked out as asked: whether it's open, the time and the weather there.)
  const fresh = async (info: PlaceInfo): Promise<PlaceInfo> => {
    const [hit, now] = await Promise.all([info.hit ? openAt(info.hit, a.lat, a.lng) : undefined, nowAt(a.lat, a.lng)]);
    return { ...info, ...(hit ? { hit } : {}), ...(now ? { now } : {}) };
  };
  if (kept && Date.now() - kept.at < 30 * 60_000) return fresh(kept.info);
  const id = a.id || (a.find && a.name ? await idOf(a) : "");
  const known = id ? (await lookupPlaces([id]).catch(() => null))?.get(id) : undefined;
  const info: PlaceInfo = { photos: [], pictures: pictures ? "on" : "off", ...(known ? { hit: known.hit as GeoHit } : {}) };
  if (pictures) {
    const tags = known?.tags || {};
    const [main, near] = await Promise.all([
      (async () => {
        const article = await articleOf(tags);
        let sum = article?.title ? await summary(article.lang, article.title).catch(() => ({} as Awaited<ReturnType<typeof summary>>)) : {};
        // No article of its own (a town, a neighbourhood, a stop known by name): the article of exactly that name, in
        // English or the country's language, when it's about something right there.
        if (!article && a.name.trim().length >= 3) {
          const local = LANGS[(a.cc || "").toLowerCase()];
          for (const lang of local ? ["en", local] : ["en"]) {
            sum = await summary(lang, a.name.replace(/[|#<>[\]{}]/g, " ").trim(), { lat: a.lat, lng: a.lng, km: a.km || (a.wide ? 40 : 3) }).catch(() => ({}));
            if (sum.about || sum.file) break;
          }
        }
        const own = [String(tags.wikimedia_commons || ""), String(tags.image || "").match(/File:[^?#]+$/)?.[0] || ""].filter((f) => /^File:/i.test(f)).map(decodeURIComponent);
        let pics = await commonsFiles([sum.file || "", article?.file || "", ...own].filter(Boolean), sum.about?.title || a.name).catch(() => []);
        // An article whose own picture is a flag or a map (a country, a state): its Wikidata item's photo, else the
        // wide banner travel guides use for it.
        if (!pics.length && sum.item) pics = await commonsFiles(await itemPictures(sum.item), sum.about?.title || a.name).catch(() => []);
        // Still no picture: looked for by name. Only an article of exactly that name counts here: a town hall called after
        // its town would otherwise get the town's picture.
        const found = !pics.length && !article && a.name && !a.wide ? (await placePictures([{ id: "p", name: a.name, city: a.city, cc: a.cc, lat: a.lat, lng: a.lng }]).catch(() => null))?.pictures.p : null;
        const byName = found && plain(found.title.replace(/\s*\([^)]*\)/g, "")) === plain(a.name) ? found : null;
        return { about: sum.about, pics: pics.length ? pics : byName ? [byName] : [] };
      })(),
      a.wide ? [] as PlacePicture[] : photosNear(a.lat, a.lng, 70).catch(() => [] as PlacePicture[]),
    ]);
    if (main.about) info.about = main.about;
    if (main.pics[0]) info.picture = main.pics[0];
    const file = (p: PlacePicture) => p.page || p.url;
    const seen = new Set(main.pics[0] ? [file(main.pics[0])] : []);
    info.photos = [...main.pics.slice(1), ...near].filter((p) => !seen.has(file(p)) && !!seen.add(file(p))).slice(0, 9);
  }
  cache.set(key, { at: Date.now(), info });
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return fresh(info);
}
