# How it's built

A TypeScript app built with [Vite](https://vite.dev), with [Leaflet](https://leafletjs.com) (and [MapLibre](https://maplibre.org) for the place markers, English map labels and the map in 3D), [Lucide](https://lucide.dev) icons and [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator), and no UI framework. The server is plain Node in TypeScript; its only dependencies are the Anthropic SDK and the `opening_hours` parser. When you generate, the server gathers holidays and nearby places, builds one detailed prompt and runs it through Claude Code, an API or the local server, streaming progress back to the page.

```
web/src/     the page: core, trip, places, geo, map, itinerary, generate, setup, settings, export, saves, styles
server/      the server: api.ts and routes/, ai/ (prompt, runners, chat), research/, geo/, trip/, lists/, sync/, update/
shared/      types used by both
tests/       unit tests (Vitest) and browser tests (tests/e2e)
scripts/     packaging into one executable per system
packaging/   icon and the Windows installer script
```

## Development

```sh
npm run dev         # dev server with hot reload (the API runs inside it)
npm run typecheck   # TypeScript checks
npm test            # unit tests
npm run build       # production build into dist/
npm run e2e         # browser tests against dist/ (headless Chrome or Edge; CHROME_PATH to pick one)
npm run package     # the app as one executable for this system, in release/
```

`npm run package` bakes the server and the page into a copy of Node ([single executable application](https://nodejs.org/api/single-executable-applications.html)). GitHub Actions runs the checks and tests on every push, and builds the releases for Windows (zip and [Inno Setup](https://jrsoftware.org/isinfo.php) installer), macOS and Linux when a version tag is pushed.
