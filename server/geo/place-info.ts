// What's shown about one place in the map's place panel: what OpenStreetMap says about it (opening hours, phone,
// website: from Nominatim by its id), and, when pictures from Wikimedia are switched on in Settings, a few words about
// it from Wikipedia, its picture, the photos its article shows, and photos taken right there from Wikimedia Commons. The article is the one the place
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
  // (What Commons files it under tells a map or a road sign from a view, whatever the file is called; and a tiny
  // picture is no view.)
  if (NOT_A_VIEW.test(String(meta.Categories?.value || "")) || (Number(info.width) || 9999) < 500) return null;
  return {
    url: String(info.thumburl).split("?")[0], page: String(info.descriptionurl || ""), title,
    author: text(meta.Artist?.value).slice(0, 80), licence: text(meta.LicenseShortName?.value).slice(0, 40),
  };
}
const INFO = { prop: "imageinfo", iiprop: "url|size|extmetadata", iiextmetadatafilter: "Artist|LicenseShortName|ImageDescription|Categories|Assessments" };
/** Commons categories of what shows nothing of how a place looks today: maps, road signs, flags and arms, drawings of
 *  numbers, papers, and old prints, paintings and photographs. */
const NOT_A_VIEW = /\b(maps?|locator|(road|traffic|street|direction|information|\w*lingual) signs?|signs at|flags?|coats? of arms|logos?|diagrams?|charts?|graphs?|satellite pictures|documents|signatures|banknotes|stamps|PD-Art|PD-old|\S*oldphoto|black and white photographs|in art|ukiyo-e|paintings of|engravings|drawings|lithographs|postcards)\b/i;
/** An article's sections whose pictures say least to a traveller: those about how the place is run and counted (last,
 *  when there's nothing better), and before them its history. In English and a few other languages' words. */
const RUN_AND_COUNTED = /government|politi|admini|amministra|verwaltung|econom|wirtschaft|transport|verkehr|demogra|mographie|population|popola|bevölkerung|language|lingu|sprache|education|sport|infrastr|media|notable|people|person|international|twin|sister|gemell|jumel|partnerst|climat|klima|clima|subdivision|municipalit|health|military|industr|etymolog|toponym|\bnames?\b|utilit|\blaw\b|crime/i;
const HISTORY = /histor|histoire|storia|geschichte|background/i;

/** Commons files by name, as pictures 960 px wide. */
async function commonsFiles(files: string[], title: string): Promise<PlacePicture[]> {
  const names = [...new Set(files.map((f) => f.replace(/^(File|Image):/i, "").trim()).filter(photo))].slice(0, 6);
  if (!names.length) return [];
  const got = await mw("commons.wikimedia.org", { titles: names.map((n) => `File:${n}`).join("|"), ...INFO, iiurlwidth: "960" });
  // (In the order asked for: the article's own picture first.)
  const order = (t: string) => { const i = names.findIndex((n) => n.replace(/_/g, " ") === String(t).replace(/^File:/, "")); return i < 0 ? 99 : i; };
  return ((got.query?.pages || []) as any[]).sort((x, y) => order(x.title) - order(y.title)).map((p) => picture(p, title)).filter((p): p is PlacePicture => !!p);
}

/** Commons' answer as pictures, in its order, each with what it shows as its title (its description, else its file's name). */
const described = (got: any): PlacePicture[] => ((got.query?.pages || []) as any[]).sort((a, b) => (a.index || 0) - (b.index || 0))
  .map((p) => picture(p, text(p.imageinfo?.[0]?.extmetadata?.ImageDescription?.value).slice(0, 120) || String(p.title || "").replace(/^File:|\.\w+$/g, "")))
  .filter((p): p is PlacePicture => !!p);

/** Photos taken within `metres` of the spot, from Commons. */
async function photosNear(lat: number, lng: number, metres: number): Promise<PlacePicture[]> {
  return described(await mw("commons.wikimedia.org", {
    generator: "geosearch", ggsnamespace: "6", ggscoord: `${lat}|${lng}`, ggsradius: String(metres), ggslimit: "20", ...INFO, iiurlwidth: "640",
  }));
}

/** Photos of this very place: those at Commons that name it (under any of its names) and were taken within 300 m. */
async function photosOf(names: string[], lat: number, lng: number): Promise<PlacePicture[]> {
  const lists = await Promise.all(names.map((n) => mw("commons.wikimedia.org", {
    generator: "search", gsrnamespace: "6", gsrlimit: "8", gsrsearch: `filetype:bitmap "${n.replace(/["\\]/g, " ")}" nearcoord:300m,${lat},${lng}`, ...INFO, iiurlwidth: "640",
  }).then(described).catch(() => [] as PlacePicture[])));
  return lists.flat();
}
/** Whether a photo says it shows the place: one of its names in what the photo is called or described as. */
function names(p: PlacePicture, called: string[]): boolean {
  let file = p.page.split("File:")[1] || "";
  try { file = decodeURIComponent(file); } catch { /* as it is */ }
  const said = ` ${plain(`${p.title} ${file}`)} `;
  // (A short name in Latin letters only as a word of its own: "Bar" isn't in "Barcelona".)
  return called.some((n) => { const w = plain(n); return !!w && (/^[\x00-\x7f]*$/.test(w) ? said.includes(` ${w} `) : said.includes(w)); });
}

/** The photos an article shows, from Commons only (a picture kept at Wikipedia itself isn't freely licensed), the ones
 *  a traveller would look at first: those of its sections about the place itself, then its history, last how it's run
 *  and counted; in the article's order, pictures Commons marks as good ones ahead within each. Each with its file's name as its title. */
async function articlePhotos(lang: string, title: string): Promise<PlacePicture[]> {
  const host = `${lang}.wikipedia.org`;
  const [res, parsed] = await Promise.all([
    fetch(`https://${host}/api/rest_v1/page/media-list/${encodeURIComponent(title.replace(/ /g, "_"))}`, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(10000) }),
    mw(host, { action: "parse", page: title, prop: "sections", redirects: "1" }).catch(() => null),
  ]);
  if (!res.ok) return [];
  // Each section's rank: 0 what there is to see, 1 its history, 2 how the place is run. A part of a section goes by
  // the whole section too ("Culture > Language" is about the language).
  const rank = new Map<number, number>([[0, 0]]);
  let above = "";
  for (const sec of (parsed?.parse?.sections || []) as any[]) {
    const line = text(sec.line);
    if (Number(sec.toclevel) === 1) above = line;
    const path = above === line ? line : `${above} ${line}`;
    rank.set(Number(sec.index), RUN_AND_COUNTED.test(path) ? 2 : HISTORY.test(path) ? 1 : 0);
  }
  const clean = (t: unknown) => String(t || "").replace(/^(File|Image):/i, "").replace(/_/g, " ").trim();
  const items = (((await res.json() as any)?.items || []) as any[]).filter((i) => i?.type === "image" && i.showInGallery !== false && photo(clean(i.title)));
  const at = new Map<string, { rank: number; pos: number }>();
  items.forEach((i, pos) => { const n = clean(i.title); if (!at.has(n)) at.set(n, { rank: rank.get(Number(i.section_id)) ?? 0, pos }); });
  // (One question to Commons takes 50 files: the best-placed ones.)
  const names = [...at.keys()].sort((x, y) => at.get(x)!.rank - at.get(y)!.rank || at.get(x)!.pos - at.get(y)!.pos).slice(0, 50);
  if (!names.length) return [];
  const got = await mw("commons.wikimedia.org", { titles: names.map((n) => `File:${n}`).join("|"), ...INFO, iiurlwidth: "640" });
  const good = (p: any) => (/featured|quality|valued/.test(String(p.imageinfo?.[0]?.extmetadata?.Assessments?.value || "")) ? 0 : 1);
  const place = (p: any) => at.get(clean(p.title)) || { rank: 3, pos: 999 };
  return ((got.query?.pages || []) as any[])
    .sort((x, y) => place(x).rank - place(y).rank || good(x) - good(y) || place(x).pos - place(y).pos)
    .map((p) => picture(p, clean(p.title).replace(/\.\w+$/, "")))
    .filter((p): p is PlacePicture => !!p)
    .slice(0, 14);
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
async function summary(lang: string, title: string, near?: { lat: number; lng: number; km: number }): Promise<{ about?: PlaceInfo["about"]; file?: string; item?: string; page?: { lang: string; title: string } }> {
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
  let from = lang;
  if (en) { const english = await ask("en", String(en)).catch(() => null); if (english && !english.missing && english.extract) { page = english; from = "en"; } }
  // (Without how it's said and written elsewhere: "The Eiffel Tower ( EYE-fəl; French: Tour Eiffel [tuʁ ɛfɛl] ) is…".)
  const words = String(page.extract || "").replace(/\s+/g, " ").replace(/^([^.(]{0,80}?)\s*\((?:[^()]|\([^()]*\))*\)/, "$1").replace(/\s+([,.;])/g, "$1").trim();
  const desc = String(page.description || "").trim();
  return { file, item, page: { lang: from, title: String(page.title || title) }, ...(words ? { about: { text: words.length > 420 ? `${words.slice(0, 400).replace(/\s+\S*$/, "")}…` : words, url: String(page.fullurl || ""), title: String(page.title || title), ...(desc && desc.length < 90 ? { desc } : {}) } } : {}) };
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
    const local = LANGS[(a.cc || "").toLowerCase()];
    // What it's called: here, in OpenStreetMap, and in the country's language.
    const called = [...new Set([a.name, tags.name, local ? tags[`name:${local}`] : "", local ? tags[`brand:${local}`] : ""].map((n) => String(n || "").trim())
      .filter((n) => plain(n).length >= (/^[\x00-\x7f]*$/.test(n) ? 4 : 2)))].slice(0, 3);
    // One branch of a chain: the chain's article and its picture (its headquarters, a branch elsewhere) aren't this place's.
    const branch = !!(tags["brand:wikidata"] || tags.brand) && !tags.wikidata && !tags.wikipedia;
    const [main, near, own, chain] = await Promise.all([
      (async () => {
        const article = await articleOf(tags);
        let sum = article?.title ? await summary(article.lang, article.title).catch(() => ({} as Awaited<ReturnType<typeof summary>>)) : {};
        // No article of its own (a town, a neighbourhood, a stop known by name): the article of exactly that name, in
        // English or the country's language, when it's about something right there.
        if (!article && !branch && a.name.trim().length >= 3) {
          for (const lang of local ? ["en", local] : ["en"]) {
            sum = await summary(lang, a.name.replace(/[|#<>[\]{}]/g, " ").trim(), { lat: a.lat, lng: a.lng, km: a.km || (a.wide ? 40 : 3) }).catch(() => ({}));
            if (sum.about || sum.file) break;
          }
        }
        const own = [String(tags.wikimedia_commons || ""), String(tags.image || "").match(/File:[^?#]+$/)?.[0] || ""].filter((f) => /^File:/i.test(f)).map(decodeURIComponent);
        const [first, shown] = await Promise.all([
          commonsFiles([sum.file || "", article?.file || "", ...own].filter(Boolean), sum.about?.title || a.name).catch(() => []),
          sum.page ? articlePhotos(sum.page.lang, sum.page.title).catch(() => [] as PlacePicture[]) : [] as PlacePicture[],
        ]);
        let pics = first;
        // An article that shows little (a small town's, in English): the photos of the one in the country's language too.
        if (shown.length < 6 && sum.item && sum.page && local && local !== sum.page.lang) {
          const there = await mw("www.wikidata.org", { action: "wbgetentities", ids: sum.item, props: "sitelinks", sitefilter: `${local}wiki` })
            .then((got) => String(got.entities?.[sum.item!]?.sitelinks?.[`${local}wiki`]?.title || "")).catch(() => "");
          if (there) shown.push(...await articlePhotos(local, there).catch(() => [] as PlacePicture[]));
        }
        // An article whose own picture is a flag or a map (a country, a state): its Wikidata item's photo, else the
        // wide banner travel guides use for it.
        if (!pics.length && sum.item) pics = await commonsFiles(await itemPictures(sum.item), sum.about?.title || a.name).catch(() => []);
        // Still no picture: looked for by name. Only an article of exactly that name counts here (a town hall called after
        // its town would otherwise get the town's picture), and only one about something that is right there (a snack bar
        // isn't the singer of its name).
        const found = !pics.length && !article && !branch && a.name && !a.wide ? (await placePictures([{ id: "p", name: a.name, city: a.city, cc: a.cc, lat: a.lat, lng: a.lng }], false, true).catch(() => null))?.pictures.p : null;
        const byName = found && plain(found.title.replace(/\s*\([^)]*\)/g, "")) === plain(a.name) ? found : null;
        // (The article's own photos after its picture: a town's sights, a temple's halls.)
        return { about: sum.about, pics: [...(pics.length ? pics : byName ? [byName] : []), ...shown] };
      })(),
      a.wide ? [] as PlacePicture[] : photosNear(a.lat, a.lng, 70).catch(() => [] as PlacePicture[]),
      a.wide || !called.length ? [] as PlacePicture[] : photosOf(called, a.lat, a.lng),
      // A branch: what its chain looks like, from the chain's article (said to be the chain's, not this place's).
      (async () => {
        if (!branch || !/^Q\d+$/.test(tags["brand:wikidata"] || "")) return [] as PlacePicture[];
        const article = await articleOf({ wikidata: tags["brand:wikidata"] });
        return article?.title ? (await articlePhotos(article.lang, article.title).catch(() => [] as PlacePicture[])).slice(0, 3) : [];
      })(),
    ]);
    if (main.about) info.about = main.about;
    const file = (p: PlacePicture) => p.page || p.url;
    const seen = new Set<string>(), once = (list: PlacePicture[]) => list.filter((p) => !seen.has(file(p)) && !!seen.add(file(p)));
    // Its own: the article's, then the photos that name it (found by its name close by, or among those taken right there).
    const mine = once([...main.pics, ...own, ...near.filter((p) => names(p, called))]);
    if (mine[0]) info.picture = mine[0];
    const others = once(chain).map((p) => ({ ...p, from: "chain" as const }));
    if (others.length) info.chain = String(tags["brand:en"] || tags.brand || a.name);
    info.photos = [...mine.slice(1, 15), ...others, ...once(near).slice(0, 9).map((p) => ({ ...p, from: "near" as const }))];
  }
  cache.set(key, { at: Date.now(), info });
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return fresh(info);
}
