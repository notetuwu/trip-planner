# Local Trip Planner

An AI travel planner that runs on your own computer. Enter your stays and the places you want to see, and it plans every day on a map. Free, no account.

**[Download for Windows, macOS or Linux](https://github.com/notetuwu/trip-planner/releases/latest)**

![A trip to Kyoto and Osaka: stays, the plan for one day, the map and the trip chat](docs/screenshot.png)

## Features

- Day-by-day plans with opening hours, costs, public holidays and routes
- Real places from OpenStreetMap, plus your own Google Maps lists
- Road trips: describe one and get a route of stays
- A chat that answers questions and changes the plan, with undo
- Split days, when part of the group does something else
- Shared expenses and who owes whom
- A journal of how the days really went
- Your photos on the map
- An offline copy for your phone, calendar and map files, and a printout
- Planning together through Google Drive, Dropbox or a shared folder ([Google setup](docs/google-sync.md), [Dropbox setup](docs/dropbox-sync.md))

[Everything it does](docs/features.md)

## Download

| System | File |
| --- | --- |
| Windows | `…-windows-x64-setup.exe`, or `…-windows-x64-portable.zip` (unzip and run `Trip Planner.exe`) |
| macOS | `…-macos-arm64.zip` (Apple Silicon) or `…-macos-x64.zip` (Intel): unzip and move it to Applications |
| Linux | `…-linux-x64.tar.gz`: unpack and run `trip-planner` |

The app isn't code-signed, so the first start shows a warning. On Windows, click **More info → Run anyway**. On macOS, right-click the app and choose **Open**.

Your trips are saved in:

- Windows: `%APPDATA%\Trip Planner` (the portable version uses the `data` folder next to it)
- macOS: `~/Library/Application Support/Trip Planner`
- Linux: `~/.local/share/trip-planner`

## Choosing a model

You need one of these:

- **Claude Code**, installed and logged in. Plans count toward your Claude plan.
- **A Gemini key**, free from [Google AI Studio](https://aistudio.google.com/apikey) with daily limits. On the free tier, Google may use what you send to improve its products.
- **An API key** from [Anthropic](https://console.anthropic.com/settings/keys), [OpenAI](https://platform.openai.com/api-keys) or [OpenRouter](https://openrouter.ai/keys). You pay per use.
- **A local model** through Ollama, LM Studio or similar. Free and private, but slower and less thorough on long trips.

The quick start guide in the app helps you set one up. [More about models](docs/models.md)

## Run from source

Needs [Node.js](https://nodejs.org) 22.12 or newer (and Python 3 for `start.py`).

```sh
python start.py            # installs, builds if needed, starts it and opens http://localhost:5173
python start.py --dev      # with hot reload while you change the code
```

Or `npm install`, `npm run build` and `npm start`. Run from source, trips are kept in `saves/`, place lists in `lists/` and lookups in `cache/`, all git-ignored. After pulling changes, restart it so the server picks them up.

Settings can also be set with [environment variables](docs/configuration.md). For the code, see [how it's built](docs/developing.md) and [running inside a portal](docs/portal.md).

## Services it uses

The app runs locally but calls these public services, free or with your own free key. Please keep use personal and moderate; requests are rate-limited and cached on purpose. Settings → Credits lists them all with their licences.

- [Nominatim](https://nominatim.org) and [Photon](https://photon.komoot.io): finding places. [Overpass API](https://overpass-api.de): sights and restaurants around each stay.
- [OSRM](https://project-osrm.org) and [FOSSGIS routing](https://routing.openstreetmap.de): walking, cycling and driving routes. [Transitous](https://transitous.org): public transport routes and timetables.
- [OpenStreetMap](https://www.openstreetmap.org) and [OpenFreeMap](https://openfreemap.org) tiles; Esri World Imagery for the satellite map (in 3D over Mapterhorn's terrain tiles), Esri World Street Map in the phone file.
- [Nager.Date](https://date.nager.at): public holidays. [Open-Meteo](https://open-meteo.com): weather. [Wikipedia, Wikivoyage and Wikidata](https://www.wikimedia.org): research when no web search is set up.
- [Frankfurter](https://frankfurter.dev): exchange rates. [fuel-prices.eu](https://www.fuel-prices.eu), [Natural Resources Canada](https://natural-resources.canada.ca), the [Australian Institute of Petroleum](https://aip.com.au) and the [US EIA](https://www.eia.gov): fuel prices.
- Optional: [Geoapify](https://www.geoapify.com) (faster place search), Google Drive and Dropbox (sync and photo folders), an Archmarshal Drive (photo folders, by its link), [Wikimedia Commons](https://commons.wikimedia.org) (pictures in the preview).

Map data © OpenStreetMap contributors. The Google Maps list import uses the same unofficial endpoint as a list's share page and can break when Google changes it; lists imported by link come with exact locations, while a [Takeout](https://takeout.google.com) CSV always works but needs every place looked up.

## Privacy

Trips stay on your computer unless you sync them. Cloud models get what they need to plan, and the services above get things like place names and dates. Details in [PRIVACY.md](PRIVACY.md).

## Support

If you like it, you can buy me a coffee.

<a href="https://www.buymeacoffee.com/notetwo" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="32"></a>

## License

[MIT](LICENSE)
