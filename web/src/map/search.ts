// The main map's search bar and sidebar (see place-search.ts): picking a result goes there and opens the place panel.
import * as L from "leaflet";
import type { GeoHit } from "../../../shared/types";
import { $ } from "../core/dom";
import { session } from "../core/state";
import { openPlacePanel } from "./add";
import { map } from "./map";
import { type PlaceSearch, placeSearch } from "./place-search";

let bar: PlaceSearch | null = null;

/** Closes the suggestions; true when they were open (a click on the map then only closes them). */
export const closeMapSearch = () => !!bar?.close();
/** The sidebar, for the place panel to show itself in. */
export const mapSearchBar = () => bar;

function pick(r: GeoHit, pinned: boolean) {
  if (!map) return;
  session.userMoved = true;
  openPlacePanel(L.latLng(r.lat, r.lng), { name: r.name, label: r.label, hit: r, pinned, go: true, fromList: session.places.some((p) => p.title === r.name) });
}

export function initMapSearch() {
  bar = placeSearch($<HTMLFormElement>("#mapSearch"), { map: () => map, placeholder: "Search places, streets, stations", onPick: pick });
}
