import { describe, expect, it } from "vitest";
import { kindFilters, kindQuery, typeOf } from "../server/geo/area-search";
import { kindAndWhere, nearFirst } from "../server/geo/search";
import { openNow } from "../server/trip/hours";
import { foodWish, kindLabel, kindTags, servesWish } from "../shared/place-kinds";
import type { GeoHit } from "../shared/types";

describe("searching an area for a kind of place", () => {
  it("knows everyday words, in the singular and plural", () => {
    expect(kindFilters("konbini")).toEqual(['["shop"="convenience"]']);
    expect(kindFilters("Convenience Stores")).toEqual(['["shop"="convenience"]']);
    expect(kindFilters("ATMs")).toContain('["amenity"="atm"]');
    expect(kindFilters("ramen")).toEqual(['["cuisine"~"ramen",i]']);
  });
  it("knows them in Czech and German too, with or without accents", () => {
    expect(kindFilters("rathaus")).toEqual(['["amenity"="townhall"]']);
    expect(kindLabel("Rathaus")).toBe("Town halls");
    expect(kindLabel("lékárna")).toBe("Pharmacies");
    expect(kindLabel("Apotheke")).toBe("Pharmacies");
    expect(kindLabel("restaurace")).toBe("Restaurants");
  });
  it("asks nothing for a name", () => {
    expect(kindFilters("mcdonalds")).toEqual([]);
    expect(kindLabel("mcdonalds")).toBe("");
    expect(kindQuery("mcdonalds", [34.6, 135.4, 34.7, 135.5])).toBe("");
  });
  it("asks for the kind in the box only", () => {
    expect(kindQuery("toilets", [34.6, 135.4, 34.7, 135.5])).toBe('[out:json][timeout:20];(nwr["amenity"="toilets"](34.60000,135.40000,34.70000,135.50000););out center tags 200;');
  });
  it("gives the plain tags of a kind, and none for a filter with a second condition", () => {
    expect(kindTags("rathaus")).toEqual(["amenity:townhall"]);
    expect(kindTags("bars")).toEqual(["amenity:bar", "amenity:pub"]);
    expect(kindTags("temples")).toEqual([]);
  });
  it("says what a place is in words", () => {
    expect([typeOf("amenity", "fast_food"), typeOf("amenity", "townhall"), typeOf("shop", "clothes"), typeOf("shop", "bakery"), typeOf("building", "yes")])
      .toEqual(["Fast food", "Town hall", "Clothes shop", "Bakery", ""]);
  });
});

describe("something to eat", () => {
  it("is a way of eating or a dish, alone or with 'restaurant' or 'food'", () => {
    expect(foodWish("vegetarian")).toMatchObject({ diet: "vegetarian", label: "Vegetarian food" });
    expect(foodWish("Vegetarian restaurant")).toMatchObject({ diet: "vegetarian" });
    expect(foodWish("vegan food")).toMatchObject({ diet: "vegan" });
    expect(foodWish("gluten free restaurants")).toMatchObject({ diet: "gluten_free" });
    expect(foodWish("sushi restaurant")).toMatchObject({ dish: "sushi" });
    expect(foodWish("restaurants")).toBeNull();
    expect(kindLabel("vegetarian restaurant")).toBe("Vegetarian food");
  });
  it("is found by a place's tags", () => {
    const veg = foodWish("vegetarian")!;
    expect(servesWish(veg, { "diet:vegetarian": "yes" })).toBe(true);
    expect(servesWish(veg, { "diet:vegetarian": "only" })).toBe(true);
    expect(servesWish(veg, { cuisine: "indian;vegetarian" })).toBe(true);
    expect(servesWish(veg, { "diet:vegetarian": "no", cuisine: "steak_house" })).toBe(false);
    expect(servesWish(foodWish("pizza")!, { cuisine: "italian;pizza" })).toBe(true);
    expect(servesWish(foodWish("pizza")!, { cuisine: "burger" })).toBe(false);
  });
});

describe("suggestions near the map come first", () => {
  const hit = (name: string, lat: number, lng: number, kind = "attraction", cc = "de") => ({ name, lat, lng, kind, cc, label: name, country: "" }) as GeoHit;
  const here = { lat: 53.8655, lng: 10.6866 }, box: [number, number, number, number] = [53.84, 10.64, 53.89, 10.73];
  it("a town of that name far away comes after what's in view and near", () => {
    const town = hit("Rathaus", 54.75, 9.44, "town"), near = hit("Rathaus Nord", 53.88, 10.76), inView = hit("Rathaushof", 53.8657, 10.6868, "footway");
    expect(nearFirst([town, near, inView], here, box).map((h) => h.name)).toEqual(["Rathaushof", "Rathaus Nord", "Rathaus"]);
  });
  it("a big city that leads stays first", () => {
    const city = hit("Hamburg", 53.55, 9.99, "city"), pub = hit("Hamburg pub", 53.87, 10.69, "pub");
    expect(nearFirst([city, pub], here, box)[0].name).toBe("Hamburg");
  });
  it("the area that has the very name typed leads, before places merely called that around the map", () => {
    const pub = hit("Montmartre", 53.87, 10.69, "pub"), far = { ...hit("Montmartre", 48.8867, 2.3431, "quarter", "fr"), key: "place" }, hill = { ...hit("Montmartre Hill", 48.8862, 2.343, "peak", "fr"), key: "natural" };
    const stop = { ...hit("Montmartre", 48.8868, 2.344, "bus_stop", "fr"), key: "highway" };
    expect(nearFirst([pub, stop, hill, far], here, box, [], "montmartre").map((h) => h.kind)).toEqual(["quarter", "peak", "pub", "bus_stop"]);
    // (A word for a kind of place means the kind: the town halls around, not a hamlet called that.)
    const town = hit("Rathaus", 54.75, 9.44, "town"), inView = hit("Rathaus", 53.8657, 10.6868, "townhall");
    expect(nearFirst([town, inView], here, box, [], "rathaus")[0].kind).toBe("townhall");
  });
  it("a kind of place and where, taken apart", () => {
    expect(kindAndWhere("montmartre restaurant")).toEqual({ kind: "restaurant", where: "montmartre" });
    expect(kindAndWhere("pizza in naples")).toEqual({ kind: "pizza", where: "naples" });
    expect(kindAndWhere("pharmacy near union square")).toEqual({ kind: "pharmacy", where: "union square" });
    expect(kindAndWhere("montmartre")).toBeNull();
    expect(kindAndWhere("vegetarian restaurant")).toBeNull();
    expect(kindAndWhere("eiffel tower")).toBeNull();
  });
  it("without a map position, the trip's countries come first", () => {
    expect(nearFirst([hit("A", 0, 0, "x", "fr"), hit("B", 0, 0, "x", "de")], null, undefined, ["de"]).map((h) => h.name)).toEqual(["B", "A"]);
  });
});

describe("open right now", () => {
  const at = { lat: 53.87, lng: 10.69, cc: "de" };
  it("says when it closes, by the clock at the place", () => {
    // 12:00 UTC on a Tuesday is 13:00 in Berlin.
    expect(openNow("Mo-Sa 07:00-20:00", at, "Europe/Berlin", new Date("2027-03-02T12:00:00Z"))).toEqual({ now: true, until: "20:00" });
    // ... and 21:00 in Tokyo: closed until the next morning.
    expect(openNow("Mo-Sa 07:00-20:00", at, "Asia/Tokyo", new Date("2027-03-02T12:00:00Z"))).toEqual({ now: false, until: "07:00", day: "Wed" });
  });
  it("says nothing for hours it can't read", () => {
    expect(openNow("whenever", at, "Europe/Berlin")).toBeUndefined();
    expect(openNow("", at, "Europe/Berlin")).toBeUndefined();
  });
});
