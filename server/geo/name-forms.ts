// A place name as a model or a person may write it, and the simpler names to try when the map doesn't know it as
// written. Models like to say more than a name: a second name in brackets ("Swiss Valley (Schwazer Land), Austria"),
// two places as one ("Bastei & Königstein Fortress, Germany"), or a region and what to see in it ("Salzkammergut:
// Mondsee & St. Gilgen, Austria"). No map service knows those as written; it knows the parts.

/** The name as given, then simpler ones to try in turn, each keeping the country at the end: the part in brackets
 *  and the name without it; each of the places joined by "&", "and", "+" or "/"; the region before a colon. */
export function nameForms(place: string): string[] {
  const out = [place];
  const add = (q: string) => { const t = q.trim(); if (t.replace(/[,\s]/g, "")) out.push(t); };
  const brackets = place.match(/^(.*?)\s*\(([^)]*)\)\s*(.*)$/);
  if (brackets) {
    const [, before, inside, after] = brackets, country = after.replace(/^,\s*/, "");
    const withCountry = (t: string) => (country ? `${t.trim()}, ${country}` : t.trim());
    add(withCountry(inside));
    add(withCountry(before));
  } else {
    // "Region: A & B, Country": the country is what follows the last comma.
    const comma = place.lastIndexOf(","), country = comma > 0 ? place.slice(comma + 1).trim() : "", head = comma > 0 ? place.slice(0, comma) : place;
    const withCountry = (t: string) => (country ? `${t.trim()}, ${country}` : t.trim());
    const colon = head.indexOf(":"), region = colon > 0 ? head.slice(0, colon) : "", rest = colon > 0 ? head.slice(colon + 1) : head;
    const parts = rest.split(/\s+(?:&|and|und|et|e|y|\+)\s+|\s*\/\s*/i).map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1 || region) for (const p of parts) add(withCountry(p));
    if (region) add(withCountry(region));
  }
  return [...new Set(out)];
}
