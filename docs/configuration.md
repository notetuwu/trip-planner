# Configuration

Everything has a setting in the app; these environment variables are optional:

| Variable | What it does |
| --- | --- |
| `PORT` | Port to listen on (default `5173`) |
| `CLAUDE_BIN` | Path to the `claude` CLI, if it isn't found automatically |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | API keys (or add them in the app); also read from a `.env` file |
| `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `OPENROUTER_BASE_URL`, `GEMINI_BASE_URL` | Send API requests through a proxy or compatible endpoint |
| `OLLAMA_URL` | Ollama's address (default `http://127.0.0.1:11434`) |
| `STRATA_URL` | Strata's address (default `http://127.0.0.1:8080`); Settings → Local models starts and stops models only at a local one |
| `LOCAL_LLM_URLS` | More OpenAI-compatible servers to look for, comma-separated |
| `OLLAMA_NUM_CTX` | The most context Ollama is given (default 128k; Settings → Local models can fix it) |
| `BRAVE_API_KEY`, `SEARXNG_URL` | Search for local models' research (also in Settings → Search & places) |
| `GOOGLE_API_KEY` | A free Google API key for photo folders in Drive shared by link (also in Settings → Photos) |
| `GEOAPIFY_API_KEY` | A free Geoapify key: a faster third place search for long lists of saved places (also in Settings → Search & places) |
| `RESEARCH_MAX_LOOKUPS` | Most searches and page reads in one research round (default 30) |
| `TRIP_PLANNER_DATA` | Another folder for trips, place lists and caches |
| `PLACES_CSV` | A CSV of places to import on startup |
| `TRIP_PLANNER_NO_UPDATES` | `1` turns off the update check |
| `DROPBOX_APP_KEY` | Your Dropbox app's key for Dropbox sync and photos (or enter it in Settings → Accounts; see [docs/dropbox-sync.md](dropbox-sync.md)) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Google client for syncing trips through Drive, Drive photos and Gemini's exact limits (or enter it in Settings → Accounts; see [docs/google-sync.md](google-sync.md)); also read from a `.env` file |
