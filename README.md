# Local Trip Planner

**A free, open-source AI travel planner that runs on your own computer.** It turns your stays and the places you want to see into a day-by-day itinerary on a live map, plans road trips and routes, splits costs, and goes along offline on your phone. No account, no subscription, and your trips stay with you.

**[Download for Windows, macOS or Linux](https://github.com/notetuwu/trip-planner/releases/latest)** · [What it does](#what-it-does) · [Choosing a model](#choosing-a-model) · [Privacy](#privacy)

Enter where you're staying, bring in the places you'd like to see, and it plans every day: real places, opening hours, costs, public holidays and routes on a live map. Then change it in a chat, plan it together with others, keep track of who paid what, put your photos on its map, print it, or take it along as one offline file on your phone and write down how the days really went.

It plans with **Claude** through your own [Claude Code](https://claude.com/claude-code) login, with a **local model** (Ollama, LM Studio and other local servers), or with **Gemini, Claude, GPT and other cloud models** through your own API key (a Gemini key is free, with daily limits). The planner has no accounts and no server of its own: your trips stay on your computer unless you sync them through a folder.

![The planner with a Kyoto and Osaka trip: stays, a day where the group splits in two with each ride from the timetable, the day's routes on the map, and the trip chat](docs/screenshot.png)

## What it does

**Planning**
- **Any destination.** The country comes from your stays; dates chain together and every stay is placed on the map (or on the exact spot you pick).
- **Real places, not invented ones.** Sights and restaurants around each stay come from OpenStreetMap and go into the plan with their exact location.
- **Research online.** The model looks up opening hours, prices, events and connections while it plans.
- **Planned around you.** Budget, pace, fitness, when your days start, breakfast, public transport or car, the famous sights or hidden gems, your wishes and notes, and what you've already booked (tickets, a concert, an expo). Your wishes are read in any language: diets and allergies pick the restaurants, and a kind of place you ask for (a lighthouse, thermal baths) is looked for around every stay.
- **Checked before you see it.** Stops in the wrong town or closed at the planned time (holidays included), places planned twice, missing meals and thin days go back to the model to be fixed. A review shows the problems, duplicates among them, next to their days.
- **Plan a route.** Its chat changes the route or answers questions about it. Set a travel day to *however long* to be surprised: a well-planned trip through one region it picks (flown to, then explored by land), or **fully random**, where the dice pick one to three regions anywhere in the world and a theme. Describe the trip ("a road trip through the Alps, lakes and old towns") and get a route of stays, with day trips and stops on the way, on a map; change it in its chat.
- **Or plan it yourself.** Start an empty plan with a day for every date of your stays, and add stops under any day, with the place found as you type.

**Your places**
- **Google Maps lists.** Import lists by share link or Takeout CSV. Tick the lists to show on the map, and switch on **Suggest** for the ones the planner may pick from.
- **Must-sees and skips.** Star what you must see (for the whole group or some of you), say whether it's on the way or from a stay, and skip what you don't want. The Places window shows everything as a table to sort and filter.

**The trip chat**
- When the chat model's usage gets critical, a warning shows above the message box: your Claude plan's 5-hour or weekly limit, a Gemini model's daily requests, an OpenRouter key's limit or credit; for Anthropic and OpenAI, whose keys can't be asked, a per-minute limit nearly reached or credit that ran out.
- Ask anything about the trip: what's on a day, where to eat, what to book. Answers list their sources, and distances and driving times are looked up.
- Ask for a change ("make day 4 more relaxed", "Hohenwerfen on the way, not as a day trip"). In **Ask** mode it only answers, in **Manual** a change waits for **Apply**, in **Auto** small edits happen straight away. Only the days a change touches are re-planned, **Review** compares before and after, and **Undo** puts everything back.
- It can change stops, days, stays, travelers and budget, bookings, the packing list, and where a stop really is.
- It asks you rather than guessing, with answers to pick from.
- Send a picture of a place you don't know, and it works out what it is (and adds it if you ask).
- **Booking confirmations.** Attach one as a PDF, an email, a calendar invite or a screenshot, or add it from your Gmail (a read-only mail window, when you allow it): one change fills in the hotel, the stay's dates, the booking, what was paid, the day's stop and the checklist, and always waits for **Apply**. The files are kept with the trip and linked from the booking.
- It shows its thinking, can use a different model than the planner, and summarizes long conversations.

**The plan**
- **Split days.** When the group splits up, each group gets its own column, stop numbers and line on the map, also when a group splits again. The button on a group's heading says who is in it, and a stop dragged into a group's column becomes that group's.
- **Getting there.** Travel days show the journey from hotel to hotel. Public transport legs list each ride from the timetable: line, direction, where to get on and off, and departure. Each stop links to directions in Google Maps, Apple Maps or Bing Maps.
- **Every stop editable.** Time, name, cost, booking, website, how you get there and who goes. Re-plan a single day or a whole stay, drag a stop onto another day, swap two days, and search the whole itinerary. **Balance** puts every day's stops, walking, time getting around and cost side by side.
- A fuel estimate for the drives (or electricity for an electric car); public holidays and events; a weather forecast close to the trip; a "Book ahead" checklist and a packing list.

**Costs**
- Each stop's estimate against a budget per person, with a breakdown by kind, changed in place. Note what was really paid and by whom, and it replaces the estimate.
- Expenses in any currency, split among everyone or some of you, evenly or with what each person had. The payer can cover someone, and anyone can have paid their own share or paid back already.
- **Who owes** shows each person's balance, the fewest payments to settle up (part payments too) and each person's share, expense by expense.

**The journal**
- Write loosely what you really did each day, in the app or in the phone file during the trip. The model reads it against the plan and writes the day as it went, with rough times and how you got around; expenses it mentions are offered for Costs.
- A **Planned / Actual** switch shows the plan or the trip as it went: a day you didn't write about went as planned once its date has come, and any day can be changed by hand there (its stops, times and costs). The plan itself is never changed.

**The map**
- Walking, cycling and driving legs follow real paths and roads; trains, trams, metros, buses, boats and cable cars follow their routes.
- Search places, streets and stations as in a maps app, nearby ones first, or everything of a kind in view ("McDonald's", toilets, ramen, "vegetarian restaurant", "Rathaus"): red markers on the map and a sidebar of results with addresses, opening hours and websites. A result, or any spot clicked on the map, opens a place panel with what it is, when it's open, a picture and a few words from Wikipedia (when pictures are switched on), and the form to add it to the trip.
- Places on the map itself are markers to click, coloured by kind, with more of them the closer you zoom; countries, states and towns are clickable too and show their outline. A station's panel lists the lines that stop there, and a line shows all its stops.
- A flat map or a satellite map, either one in 3D too (the hills standing up, on the flat map the buildings as well), blank with only the place markers' names to begin with. The **Layers** button picks the map and its filters: blank, place markers, names in English or the local language, the land's elevation in 3D, a quiet map (its roads and markers stepped back behind your trip's lines), your stays, routes and saved places; and photos and (switched on in Settings) every transport line from OpenStreetMap.
- Hide any of the columns, give the map the whole window, or use it on a phone one section at a time.

**Photos**
- Show the photos and videos of folders on your computer, in Google Drive or in Dropbox on the map, where each was taken, and in a gallery by day of the trip, coloured and filtered by stay.
- Photos without a location are placed by their time, or by hand: drag them onto the map. Your files aren't changed.
- Delete a photo from the gallery where you're allowed to: it goes to the Drive trash or your Recycle Bin, after you confirm. Someone else's photo in your Drive folder can only be removed from the folder, where Drive allows it.
- **Preview** shows the trip in pictures, day by day, with a slideshow.

**Take it with you**
- **For phone:** one offline HTML file with the map and the days, a **Today** page with tick boxes and directions, an expense sheet and the journal; what you add there goes back into the app. On an iPhone, **For iPhone** shows a QR code to a small viewer that keeps the file on the phone and works offline.
- **Calendar:** every stop in your calendar (.ics). **Map files:** KML and GPX for Organic Maps, Garmin, Google My Maps and others. **Print / PDF:** a clean printout with a cover page.
- **Share a trip:** export it as a file that someone else imports.
- **Phone access:** Settings → Phone serves the planner on your home network behind a secret link with a QR code (away from home through Tailscale), and the open trip stays in step.

## Planning together

Trips can sync through shared folders in **Google Drive** or **Dropbox**, or through a folder on your computer (a network drive, or one that OneDrive or iCloud keeps in step). Add folders in Settings → Sync, your own or ones friends shared with you, and pick per trip where it syncs to.

- Your other computers and your friends get the trip in **Your trips**, and changes go both ways. Whoever shared it decides whether others can edit or only view it.
- Changes others make arrive while the trip is open, with a note of who changed what, **Review** and **Undo**. A history shows exactly what every change did, **Put back** undoes one of them without touching the rest, and each part of the trip says who changed it last.
- Changes to different things are joined. Where two of you changed the same thing, yours stays, theirs is kept, and you can switch to it.
- Your trip chat and your own settings stay yours. Nothing is ever deleted in a sync folder.

Google Drive and Dropbox use your own free app, set up once with the step-by-step Connect window in Settings → Accounts ([Google](docs/google-sync.md): the same project and sign-in also serve Drive photos and Gemini's exact limits; [Dropbox](docs/dropbox-sync.md)). Folders on your computer need nothing.

## Download

Get the latest version from the [Releases page](https://github.com/notetuwu/trip-planner/releases/latest). Nothing else needs to be installed.

| System | File |
| --- | --- |
| Windows | `…-windows-x64-setup.exe` (installs without admin rights), or `…-windows-x64-portable.zip` (unzip anywhere and run `Trip Planner.exe`) |
| macOS | `…-macos-arm64.zip` (Apple Silicon) or `…-macos-x64.zip` (Intel): unzip and move it to Applications |
| Linux | `…-linux-x64.tar.gz`: unpack and run `trip-planner` |

The app isn't code-signed yet, so the first start shows a warning. On Windows click **More info → Run anyway**; on macOS right-click the app and choose **Open**.

It opens in a window of its own (or a browser tab: Settings → General; on Windows the window uses WebView2, which comes with Windows) and keeps your trips in `%APPDATA%\Trip Planner` (Windows), `~/Library/Application Support/Trip Planner` (macOS) or `~/.local/share/trip-planner` (Linux). When a new version is out, a bar at the top offers it, and **Update now** installs it and restarts (on a Mac, once the app is in Applications rather than run from Downloads). Settings → Updates has **Check now**, can turn the check off, and lists what changed in every version (it opens by itself once after an update). Each older version there has **Roll back**, which keeps a copy of your data and installs that version.

On the first start a **Quick start** guide opens (the rocket next to Settings brings it back): four steps, one page at a time. A model to plan with (it checks for Claude Code, Ollama and its models and API keys, and takes keys right there), your first trip (the four steps to a plan, and what to do with one), web research for local models (Docker and SearXNG, or a Brave key) and the settings worth a look. The row of steps shows what's ready and what's missing; with nothing to plan with yet it opens on the model, otherwise on the first trip.

**Your trips** keeps every saved trip as a card with a map of its route, or in a table: search by name, town, country or year, filter by where it is and who shared it, sort by date, name or length, and open, copy, rename or delete. The open trip saves itself as you change it, earlier versions are kept, and **Recover** brings them back.

## Choosing a model

Pick one from the **Model** menu (it only offers Claude when Claude Code is installed). You need one of these:

- **Claude Code**, installed and logged in. Plans count toward your Claude plan, with no API charges.
- **A free Gemini key** from [Google AI Studio](https://aistudio.google.com/apikey), added in Settings → AI models → Google Gemini, which has a step-by-step guide. Without billing it uses Google's free tier: Flash models and a limited number of requests a day per model, and Google may use what you send to improve its products. The Model menu offers only the Gemini models that answer a test request (Google lists them all, also ones the key can't run), and Settings → AI models shows whether the key is free or paid, how many requests the planner sent today per model, the limits Google named and when they reset; the line under the Model menu shows the same for the picked model. With exact limits turned on (your own Google project), the limits are read exactly from Google Cloud, for every model, and no test requests are spent. With **Gemini Auto** picked, plans and chat answers go on with the next Gemini model the key can run when one reaches its limit (a model you pick yourself is stayed on); where the free tier doesn't include Google Search (Gemini 3 and newer), plans research through the planner's own web search instead, as local models do.
- **An API key** from [Anthropic](https://console.anthropic.com/settings/keys), [OpenAI](https://platform.openai.com/api-keys) or [OpenRouter](https://openrouter.ai/keys), added in Settings → AI models. You pay the provider per use; the key stays on your computer.
- **A local model.** Settings → Local models installs [Ollama](https://ollama.com) (on Windows; elsewhere it gives you the command), suggests current models that fit your graphics card and installs them with a progress bar. LM Studio, llama.cpp, Jan, KoboldCpp, GPT4All and vLLM are found automatically too.

Local models are free and private but slower and less thorough on long trips; bigger models plan better. The planner helps them along: real places in the prompt, its own web research for them, checks afterwards, and if a model stops part way through a long trip, it keeps the finished days and asks only for the rest. Settings → Plan style also has an experimental **step by step** mode for local models (an outline of the days, research for those days, then each day on its own), for when planning in one go gets cut off.

**Settings → Plan style → Planner → Checked (experimental)** works with every model. The model plans the whole trip in one go, as with the standard planner, and then the plan is checked in code. Every stop is found on the map by its name in the town and district the plan says it is in (never from the model's idea of coordinates, which small local models get wrong); a stop the map doesn't know is shown roughly where it should be, marked as approximate. A saved place whose pin was only looked up by name and contradicts the plan (a shop "5 minutes' walk" from a tower but pinned across town) is looked for next to that stop instead. Then come the checks that are certain: a place that isn't on the map or is twice in the trip, a way between two stops that can't be done in the time the plan itself gives it, a day without lunch or dinner, your must-sees, and what you asked for in your notes, which one short request first reads into a checklist (a day trip you name, a hike, something on a certain day). Repairs are as small as the problem: a repeat is left out and a missing meal added in code; for a place that is made up or not where the day is, the model is asked for a replacement for that one stop, and the map has to confirm it; a whole day goes back only when a must-see or one of your requests is on no day. Nothing else is changed, and whatever is still open is listed in the planning notes. A meal left as "Lunch near the castle" gets a real restaurant near that spot from OpenStreetMap, for vegan, gluten-free, halal or kosher diets only one tagged for it (OpenStreetMap has no ratings, so the stop says to check reviews). If planning in one go fails (an answer cut off), the trip is planned in steps instead: an outline, then a few days at a time, checked the same way.

**Settings → Plan style → Your taste (experimental)** learns what you like, without any of it leaving your computer. Switched on, the stops of the days as they really went (the itinerary's Actual view, from your journal) and every place in the map's place panel get a thumbs up and down, and an "it was alright" between them for a place that was fine but that you wouldn't seek out again, with why if you want to say (too crowded, the food, good value, or bad luck on the day, which doesn't count). Once eight places are rated, a local model you pick on the card writes a short profile of your taste from them, which you can read and correct; plans made by a local model then lean towards it, keep about one stop in four outside it, and leave out places you've been to and didn't like. The ratings and the profile are one file on your computer (taste.json in the data folder): never in a trip's save, a shared trip, the phone file or anything synced, not reachable from a phone on your network, and not sent to Claude, Gemini or any other model that doesn't run on your computer: plans made with those don't use it. With such a model picked, the card offers to allow it anyway, behind a warning that stays on the card, and then asks again before every plan, re-plan or fix that would send it: a profile of what you like is what advertisers pay for, and once sent it can't be taken back.

**Settings → Plan style and Search & places** fine-tunes how plans are made: the language, how much the descriptions say, how many real places go into the prompt, the number of web lookups, a research model of its own (a Gemini or local model that looks things up for whichever model plans, told only the towns, dates, must-sees, interests and what you want to see), fix rounds, and for local models thinking, creativity and how long the model stays loaded. Local models' research can use [Brave Search](https://brave.com/search/api/) (free plan, most reliable) or your own [SearXNG](https://docs.searxng.org) (which the app can set up for you in Docker, step by step, and remove again; with SearXNG chosen, Docker and it are started with the app), instead of DuckDuckGo and Wikipedia. Opened inside a portal that has SearXNG set up, research searches through the portal's instead.

## Run from source

Needs [Node.js](https://nodejs.org) 22.12 or newer (and Python 3 for `start.py`).

```sh
python start.py            # installs, builds if needed, starts it and opens http://localhost:5173
python start.py --dev      # with hot reload while you change the code
```

Or `npm install`, `npm run build` and `npm start`. Run from source, trips are kept in `saves/`, place lists in `lists/` and lookups in `cache/`, all git-ignored. After pulling changes, restart it so the server picks them up.

## Configuration

Everything has a setting in the app; these environment variables are optional:

| Variable | What it does |
| --- | --- |
| `PORT` | Port to listen on (default `5173`) |
| `CLAUDE_BIN` | Path to the `claude` CLI, if it isn't found automatically |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | API keys (or add them in the app); also read from a `.env` file |
| `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `OPENROUTER_BASE_URL`, `GEMINI_BASE_URL` | Send API requests through a proxy or compatible endpoint |
| `OLLAMA_URL` | Ollama's address (default `http://127.0.0.1:11434`) |
| `LOCAL_LLM_URLS` | More OpenAI-compatible servers to look for, comma-separated |
| `OLLAMA_NUM_CTX` | The most context Ollama is given (default 128k; Settings → Local models can fix it) |
| `BRAVE_API_KEY`, `SEARXNG_URL` | Search for local models' research (also in Settings → Search & places) |
| `GOOGLE_API_KEY` | A free Google API key for photo folders in Drive shared by link (also in Settings → Photos) |
| `GEOAPIFY_API_KEY` | A free Geoapify key: a faster third place search for long lists of saved places (also in Settings → Search & places) |
| `RESEARCH_MAX_LOOKUPS` | Most searches and page reads in one research round (default 30) |
| `TRIP_PLANNER_DATA` | Another folder for trips, place lists and caches |
| `PLACES_CSV` | A CSV of places to import on startup |
| `TRIP_PLANNER_NO_UPDATES` | `1` turns off the update check |
| `DROPBOX_APP_KEY` | Your Dropbox app's key for Dropbox sync and photos (or enter it in Settings → Accounts; see [docs/dropbox-sync.md](docs/dropbox-sync.md)) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Google client for syncing trips through Drive, Drive photos and Gemini's exact limits (or enter it in Settings → Accounts; see [docs/google-sync.md](docs/google-sync.md)); also read from a `.env` file |

## Services it uses

The app runs locally but calls these public services, free or with your own free key. Please keep use personal and moderate; requests are rate-limited and cached on purpose. Settings → Credits lists them all with their licences.

- [Nominatim](https://nominatim.org) and [Photon](https://photon.komoot.io): finding places. [Overpass API](https://overpass-api.de): sights and restaurants around each stay.
- [OSRM](https://project-osrm.org) and [FOSSGIS routing](https://routing.openstreetmap.de): walking, cycling and driving routes. [Transitous](https://transitous.org): public transport routes and timetables.
- [OpenStreetMap](https://www.openstreetmap.org) and [OpenFreeMap](https://openfreemap.org) tiles; Esri World Imagery for the satellite map (in 3D over Mapzen Terrain Tiles), Esri World Street Map in the phone file.
- [Nager.Date](https://date.nager.at): public holidays. [Open-Meteo](https://open-meteo.com): weather. [Wikipedia, Wikivoyage and Wikidata](https://www.wikimedia.org): research when no web search is set up.
- [Frankfurter](https://frankfurter.dev): exchange rates. [fuel-prices.eu](https://www.fuel-prices.eu), [Natural Resources Canada](https://natural-resources.canada.ca), the [Australian Institute of Petroleum](https://aip.com.au) and the [US EIA](https://www.eia.gov): fuel prices.
- Optional: [Geoapify](https://www.geoapify.com) (faster place search), Google Drive and Dropbox (sync and photo folders), [Wikimedia Commons](https://commons.wikimedia.org) (pictures in the preview).

Map data © OpenStreetMap contributors. The Google Maps list import uses the same unofficial endpoint as a list's share page and can break when Google changes it; lists imported by link come with exact locations, while a [Takeout](https://takeout.google.com) CSV always works but needs every place looked up.

## Inside a portal

The planner can be shown inside a portal: an app on the same computer that embeds it next to other apps and keeps one AI setup and one look for all of them. The portal serves the planner's page through itself and says so in the page (`window.__PORTAL__`) and on each request (the `x-portal-url` and `x-portal-token` headers). For those requests the API keys and local model servers are the portal's (asked from it with the token; only a portal on this computer is listened to, never a phone on the home network), the colours and font follow the portal, Settings → AI models points to the portal's settings, and the portal can ask for a saved trip to be opened or hand over a route to import (which asks first, like any import). The trip chat's booking emails then come from the Gmail accounts connected in the portal, read with a token the portal hands out for a while (no sign-in is kept here for them), and the games button is left out (the portal has the games). Opened at its own address the planner gets none of this and works as ever, also while the portal is open. See `server/portal.ts` and `web/src/core/portal.ts`.

To a portal the planner is an app like any other: it says who it is and what it offers (`GET /api/portal/manifest`), and the portal's chat calls its tools (`POST /api/portal/tools/<name>`): planning a route, listing the saved trips, reading a trip's days, bookings and kept files, its money, offering a change to an expense, and its files to download. What a tool shows in the chat is described as data and drawn by the portal; anything that changes a trip is only offered there, and happens when the person presses its button. The portal says what it lets the planner have (its models and keys, its Gmail accounts); what it doesn't stays the planner's own. The portal can also restart the planner (its Restart button): run from the source folder, the planner is built again first when the source changed, and stays as it is when the build fails; the new copy runs on its own, so a `start.py` it was started with ends. See `server/portal-app.ts` and `server/restart.ts`.

A saved trip's money can also be asked for and changed from outside the page: `GET /api/saves/<name>/money` (the plan's estimate against the budget, what was spent and by whom, who owes whom, every expense), `POST /api/saves/<name>/expenses` (add, update or remove one) and `GET /api/saves/<name>/expenses.csv`, with the same sums as the Costs window. A change is saved the way the page saves, and when the trip is the one open in a window, that window takes it the next time it looks. See `server/routes/money.ts`.

## How it's built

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

## Privacy

Everything runs on your computer: see [PRIVACY.md](PRIVACY.md).

## License

[MIT](LICENSE)
