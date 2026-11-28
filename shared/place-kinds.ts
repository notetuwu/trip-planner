// Everyday words for kinds of place ("cafe", "Rathaus", "Apotheke", "konbini") and what they mean in OpenStreetMap, for
// the map search's "in this area": the server asks for the kind, the page says what it's about to look for ("Town
// halls") and offers the common ones to pick from. English, Czech, German and the Japanese words travellers use.

export interface PlaceKind {
  /** What the results are called: "Town halls". */
  label: string;
  /** The words that mean it (the whole text typed, lower case, without accents). */
  words: RegExp;
  /** Overpass tag filters; a place matching any of them is one. */
  filters: string[];
}

export const PLACE_KINDS: PlaceKind[] = [
  { label: "Cafés", words: /^(cafes?|coffee( shops?)?|kissaten|kavarn[ay]|kava|kaffee|kaffeehaus)$/, filters: ['["amenity"="cafe"]'] },
  { label: "Restaurants", words: /^(restaurants?|places to eat|food|restaurace|jidlo|essen|gaststatten?)$/, filters: ['["amenity"="restaurant"]'] },
  { label: "Fast food", words: /^(fast ?food|takeaway|take away|rychle obcerstveni|obcerstveni|imbiss)$/, filters: ['["amenity"="fast_food"]'] },
  { label: "Bars and pubs", words: /^(bars?|pubs?|izakayas?|hospod[ay]|pivnice|kneipen?)$/, filters: ['["amenity"~"^(bar|pub)$"]', '["cuisine"~"izakaya"]'] },
  { label: "Cash machines", words: /^(atms?|cash( machines?)?|cash points?|bankomat[y]?|geldautomat(en)?)$/, filters: ['["amenity"="atm"]', '["atm"="yes"]'] },
  { label: "Pharmacies", words: /^(pharmac(y|ies)|drug ?stores?|chemists?|lekarn[ay]|apotheken?)$/, filters: ['["amenity"="pharmacy"]', '["shop"="chemist"]'] },
  { label: "Supermarkets", words: /^(supermarkets?|grocer(y|ies)|supermarket[y]?|potraviny|supermarkte?|lebensmittel)$/, filters: ['["shop"="supermarket"]'] },
  { label: "Convenience stores", words: /^(convenience( stores?)?|konbini|kombini|corner shops?|vecerk[ay])$/, filters: ['["shop"="convenience"]'] },
  { label: "Hotels", words: /^(hotels?|hostels?|accommodation|places to stay|hotely|ubytovani|unterkunft|unterkunfte)$/, filters: ['["tourism"~"^(hotel|hostel|guest_house|motel)$"]'] },
  { label: "Toilets", words: /^(toilets?|restrooms?|wc|bathrooms?|loos?|toalety|zachody?|toiletten?)$/, filters: ['["amenity"="toilets"]'] },
  { label: "Parking", words: /^(parking|car parks?|parking lots?|parkovist[ei]|parkovani|parkplatze?|parkplatz|parkhaus)$/, filters: ['["amenity"="parking"]'] },
  { label: "Train stations", words: /^(train stations?|stations?|railway stations?|nadrazi|bahnhof|bahnhofe)$/, filters: ['["railway"="station"]'] },
  { label: "Metro stations", words: /^((metro|subway)( stations?)?|u-?bahn)$/, filters: ['["station"="subway"]'] },
  { label: "Bus stops", words: /^(bus stops?|bus stations?|zastavk[ay]|autobusove nadrazi|bushaltestellen?)$/, filters: ['["highway"="bus_stop"]', '["amenity"="bus_station"]'] },
  { label: "Bakeries", words: /^(bakery|bakeries|pekarn[ay]|pekarstvi|backerei(en)?)$/, filters: ['["shop"="bakery"]'] },
  { label: "Post offices", words: /^(post offices?|post|posta|posty|postamt)$/, filters: ['["amenity"="post_office"]'] },
  { label: "Laundries", words: /^(laundr(y|ies)|laundromats?|coin laundry|pradeln[ay]|waschsalon)$/, filters: ['["shop"~"^(laundry|dry_cleaning)$"]'] },
  { label: "Museums", words: /^(museums?|muzeum|muzea|museen)$/, filters: ['["tourism"="museum"]'] },
  { label: "Sights", words: /^(sights?|attractions?|things to do|sightseeing|pamatky|sehenswurdigkeiten)$/, filters: ['["tourism"~"^(attraction|museum|viewpoint|gallery)$"]', '["historic"~"^(castle|monument|memorial|ruins|archaeological_site)$"]["name"]'] },
  { label: "Parks", words: /^(parks?|parky)$/, filters: ['["leisure"="park"]'] },
  { label: "Temples", words: /^(temples?)$/, filters: ['["amenity"="place_of_worship"]["religion"="buddhist"]'] },
  { label: "Shrines", words: /^(shrines?)$/, filters: ['["amenity"="place_of_worship"]["religion"="shinto"]'] },
  { label: "Churches", words: /^(church(es)?|kostel[y]?|kirchen?)$/, filters: ['["amenity"="place_of_worship"]["religion"="christian"]'] },
  { label: "Town halls", words: /^(town halls?|city halls?|radnice|mestsky urad|obecni urad|magistrat|rathaus|rathauser)$/, filters: ['["amenity"="townhall"]'] },
  { label: "Petrol stations", words: /^((petrol|gas|fuel)( stations?)?|benzink[ay]|cerpaci stanice|tankstellen?)$/, filters: ['["amenity"="fuel"]'] },
  { label: "Chargers", words: /^((ev )?charg(ers?|ing( stations?)?)|nabijeck[ay]|ladestation(en)?)$/, filters: ['["amenity"="charging_station"]'] },
  { label: "Ice cream", words: /^(ice cream|gelato|zmrzlin[ay]|eis|eisdielen?)$/, filters: ['["amenity"="ice_cream"]', '["cuisine"~"ice_cream"]'] },
  { label: "Viewpoints", words: /^(viewpoints?|vyhlidk[ay]|rozhledn[ay]|aussichtspunkte?)$/, filters: ['["tourism"="viewpoint"]'] },
  { label: "Baths and hot springs", words: /^(onsens?|hot springs?|bath ?houses?|sentos?|lazne|therme)$/, filters: ['["amenity"="public_bath"]', '["natural"="hot_spring"]'] },
  { label: "Hospitals", words: /^(hospitals?|nemocnice|krankenhaus|krankenhauser)$/, filters: ['["amenity"="hospital"]'] },
  { label: "Banks", words: /^(banks?|bank[ay]|banken)$/, filters: ['["amenity"="bank"]'] },
  { label: "Castles", words: /^(castles?|chateaus?|hrad[y]?|zamek|zamky|burg(en)?|schloss|schlosser)$/, filters: ['["historic"="castle"]'] },
  { label: "Playgrounds", words: /^(playgrounds?|hriste|detske hriste|spielplatze?|spielplatz)$/, filters: ['["leisure"="playground"]'] },
];

/** Dishes: the kind of food as well as the name ("ramen" also finds the ramen shops called something else). */
const CUISINES = ["ramen", "sushi", "pizza", "burger", "curry", "udon", "soba", "tempura", "yakitori", "okonomiyaki", "takoyaki", "gyoza", "tonkatsu", "kebab", "tacos", "noodle", "steak", "indian", "thai", "chinese", "korean", "italian", "french", "mexican", "vietnamese", "japanese", "greek", "seafood", "bbq"];
/** Ways of eating, by OpenStreetMap's diet:* tag: the words for each (as typed, without accents). */
const DIETS: [string, string, RegExp][] = [
  ["vegetarian", "Vegetarian food", /^(vegetarian|veggie|vegetariansk[aey]|vegetarisch)$/],
  ["vegan", "Vegan food", /^(vegan|vegansk[aey]|veganisch)$/],
  ["gluten_free", "Gluten-free food", /^(gluten[ -]?free|bezlepkov[aey]|bez lepku|glutenfrei)$/],
  ["halal", "Halal food", /^halal$/],
  ["kosher", "Kosher food", /^(kosher|koser)$/],
  ["lactose_free", "Lactose-free food", /^(lactose[ -]?free|bez laktozy|laktosefrei)$/],
];

/** Text as it's compared: lower case, one space between words, accents taken off ("Lékárna" is "lekarna"). */
export const plainWord = (q: string) => q.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ");

/** Something to eat that's asked for: a dish or a cuisine ("ramen", "pizzas", "sushi restaurant"), or a way of eating
 *  ("vegetarian", "vegan food", "gluten free restaurants"). Found by what a place's tags say, not only by its name. */
export interface FoodWish { label: string; diet?: string; dish?: string }
export function foodWish(q: string): FoodWish | null {
  const w = plainWord(q).replace(/ (food|restaurants?|restaurace|places|options|cafes?|jidlo|essen)$/, "");
  const diet = DIETS.find(([, , words]) => words.test(w));
  if (diet) return { label: diet[1], diet: diet[0] };
  const dish = CUISINES.find((c) => w === c || w === `${c}s`);
  return dish ? { label: dish[0].toUpperCase() + dish.slice(1), dish } : null;
}
/** Does a place (its OpenStreetMap tags) have what's asked for? */
export function servesWish(wish: FoodWish, tags: Record<string, unknown>): boolean {
  const cuisine = String(tags.cuisine || "").toLowerCase();
  if (wish.dish) return cuisine.includes(wish.dish);
  return /^(yes|only)$/.test(String(tags[`diet:${wish.diet}`] || "")) || cuisine.split(";").some((c) => c.trim() === wish.diet);
}

/** The tag filters an everyday word means (none for a name). */
export function kindFilters(q: string): string[] {
  const w = plainWord(q), out: string[] = [];
  for (const k of PLACE_KINDS) if (k.words.test(w)) out.push(...k.filters);
  const wish = foodWish(q);
  if (wish?.dish) out.push(`["cuisine"~"${wish.dish}",i]`);
  if (wish?.diet) out.push(`["diet:${wish.diet}"~"^(yes|only)$"]`, `["cuisine"~"${wish.diet}",i]`);
  return out;
}

/** What an everyday word's results are called ("Town halls" for "Rathaus", "Ramen" for "ramen"); "" for a name. */
export function kindLabel(q: string): string {
  const w = plainWord(q);
  return PLACE_KINDS.find((k) => k.words.test(w))?.label || foodWish(q)?.label || "";
}

/** A kind's filters as plain "key:value" tags, for a service that only takes those (a filter with a second condition,
 *  like a temple's religion or a dish, has none). */
export function kindTags(q: string): string[] {
  const out: string[] = [];
  for (const f of kindFilters(q)) {
    const m = f.match(/^\["(\w+)"(?:="(\w+)"|~"\^\(([\w|]+)\)\$")\]$/);
    if (m) for (const v of (m[2] || m[3]).split("|")) out.push(`${m[1]}:${v}`);
  }
  return [...new Set(out)];
}
