# Chisai Fantasy Football

The homepage for the Chisai fantasy football league: standings, transaction leaders, start/sit accuracy and an all-time record book, built from the [Sleeper API](https://docs.sleeper.com/).

It is a static [Astro](https://astro.build/) site. League data is downloaded on a schedule and saved in the repo, so visiting the site never calls Sleeper.

## How it works

```
Sleeper API ──(daily GitHub Action)──> data/raw/*.json ──(build)──> src/data/site.json ──> Astro pages
```

1. **`npm run fetch`** (`scripts/fetch-sleeper.mjs`) downloads the current league and follows `previous_league_id` back through every past season. Finished seasons are cached forever, only weeks that have started are fetched, and the 5 MB player list is downloaded at most once a day and trimmed to the players we use (plus a ranked pool of active players for the waiver wire). Trending adds are 1 small call per run. A normal daily run is a few dozen calls.
2. **`npm run stats`** (`scripts/build-stats.mjs`) turns the raw data into `src/data/site.json`: standings, transaction counts, start/sit accuracy and record-book stats. The math lives in `scripts/lib/stats.mjs` and has tests.
3. **`npm run build`** runs the stats step and builds the pages into `dist/`.

### Pages

| URL | What it shows |
| --- | --- |
| `/` | Current standings, top 5 transaction leaders, top 5 start/sit accuracy, reigning champion |
| `/standings/` | Full standings with the playoff cut line |
| `/transactions/` | Waivers, free agent pickups, trades and FAAB spent per team |
| `/start-sit/` | Actual points vs. the best possible lineup each week |
| `/waivers/` | Best available free agents with IR-eligible badges, plus trending free agents |
| `/record-book/` | Champions, all-time standings, single-game and season records |
| `/seasons/<year>/` | Standings, transactions and start/sit for one season |

All URLs end in `/` and are served as `folder/index.html`, so there are no redirects.

### Components

Each block on the site is an Astro component in `src/components/` that takes plain data as props: `Standings`, `TransactionLeaders`, `StartSitAccuracy`, `AllTimeTable`, `ChampionsList`, `RecordList`, `SeasonView` and `TeamCell`. Pages in `src/pages/` just pick data from `site.json` and pass it to them.

### How the stats are worked out

- **Standings** use Sleeper's own regular-season wins, losses and points. Ties in the standings are broken by points for.
- **Transactions** count completed waiver claims, free agent adds and trades. A trade counts once for each team in it. Failed claims and commissioner moves are ignored.
- **Start/sit accuracy** compares each team's actual score with the best lineup it could have set from that week's roster (using Sleeper's `players_points`). Lineup slots are filled from the most restrictive (QB, K…) to the most flexible (FLEX, SUPER_FLEX). The current week is left out until it is fully scored.
- **Waiver wire** lists players no Chisai team has rostered, ordered by Sleeper's player ranking (`search_rank`). A player is **IR eligible** when the league has IR slots and their injury status is IR or PUP, or a status the league allows on IR (Out, Doubtful, Suspended, etc., from the league's `reserve_allow_*` settings). It also shows **% Rostered / % Start** across all Sleeper leagues (the numbers in Sleeper's mobile app), from the undocumented `api.sleeper.com/players/nfl/research/<type>/<season>/<week>` endpoint, fetched once a day. If that endpoint fails or changes, the fetch logs a warning, the columns are hidden and free agents fall back to Sleeper's player ranking. Sleeper-wide trending adds (last 24 hours) are shown too, limited to players nobody in Chisai has rostered.
- **Record book** follows each manager's Sleeper user ID across seasons, so records stay with the person when they rename their team. Champions come from the winners bracket.

## The 2025 Yahoo season

Before moving to Sleeper in 2026, Chisai played on Yahoo. The 2025 Yahoo season (league 522741) is downloaded once and committed in `data/yahoo/2025/`, so it shows up in the record book, the champions list and at `/seasons/2025/`, and the site never calls Yahoo for it again.

- `scripts/lib/yahoo-client.mjs` is a small, reusable Yahoo Fantasy API client (OAuth token refresh, rate-limit retries, helpers for Yahoo's JSON shape). Use it for future Yahoo features too.
- `scripts/lib/yahoo.mjs` turns the saved responses into the same season shape as the Sleeper seasons (standings, games, transactions, start/sit from weekly lineups). It has tests.
- `scripts/fetch-yahoo.mjs` (`npm run fetch:yahoo`) does the download: league, settings, standings, transactions, every week's scoreboard and every team's weekly lineup (about 220 calls). Files already saved are skipped, so a run that stops part way can be run again.
- **Managers:** records follow the person, so each Yahoo manager has to be matched to their Sleeper user. Exact matches of Yahoo nickname or team name to Sleeper names happen automatically; the rest go in `data/yahoo/managers.json` (Yahoo manager guid → Sleeper user ID). `npm run stats` lists anyone not matched.

### Credentials

Never commit Yahoo keys or tokens. They live in GitHub Actions secrets (**Settings → Secrets and variables → Actions**):

| Secret | What it is |
| --- | --- |
| `YAHOO_CLIENT_ID` | The Yahoo app's Client ID (Consumer Key) |
| `YAHOO_CLIENT_SECRET` | The Yahoo app's Client Secret (Consumer Secret) |
| `YAHOO_REFRESH_TOKEN` | Optional. Only needed for features that call Yahoo on a schedule. Get one with `npm run yahoo:auth` on your own computer. |

Netlify does not need any of them: deploys use the committed data.

### Running the import

1. Open `https://api.login.yahoo.com/oauth2/request_auth?client_id=<YAHOO_CLIENT_ID>&redirect_uri=https%3A%2F%2Flocalhost%3A8080&response_type=code`, sign in and click **Agree**.
2. The browser lands on a `https://localhost:8080/?code=...` page that does not load. That is expected. Copy the code after `code=`.
3. Within 10 minutes, go to **Actions → Import Yahoo season → Run workflow**, paste the code into the first box and run it. It commits `data/yahoo/2025/` to `main`, which redeploys the site.

## Local development

Requires Node 22.

```sh
npm install
npm run fetch     # download league data into data/raw (skip this to use mock data)
npm run dev       # http://localhost:4321/
```

To work on the design without calling Sleeper at all:

```sh
npm run mock
DATA_DIR=.mock-data npm run dev
```

Run the tests with `npm test`.

## Deploying (Netlify)

The repo is set up for Netlify, which gives every pull request its own preview URL.

1. Sign in at [app.netlify.com](https://app.netlify.com/) with GitHub.
2. Choose **Add new project → Import an existing project → GitHub**, and pick `taggamemnon/chisai-fantasy`. Allow the Netlify GitHub app to access the repo when asked.
3. Netlify reads `netlify.toml`, so leave the build settings as they are (build command `npm run build:deploy`, publish folder `dist`). Click **Deploy**.
4. Optional: under **Domain management**, rename the site (for example `chisai.netlify.app`) or add your own domain.

After that:

- **Every pull request** gets a Deploy Preview. Netlify posts its URL as a check on the PR ("deploy-preview-N--your-site.netlify.app").
- **Every push to `main`** deploys the live site.
- **The "Update Sleeper data" workflow** checks Sleeper every day at 10:00 UTC and commits new data to `main`, which redeploys the site. You can also run it by hand from the repo's **Actions** tab (**Update Sleeper data → Run workflow**).
- **Pushes that only change the README or `.github/`** skip the Netlify build (see `ignore` in `netlify.toml`).

### Keeping Netlify credits in check

On Netlify's Free plan every production deploy costs 15 of the 300 monthly credits, so about 20 deploys a month. Deploy Previews are free. To stay under that, the data workflow:

- During the season only commits on the days in the `DATA_DEPLOY_DAYS` repository variable (default `Tue,Thu`, about 9 deploys a month: Tuesday picks up the final weekly results after Monday night, Thursday picks up Wednesday waivers before Thursday night games). Set it under **Settings → Secrets and variables → Actions → Variables** to `daily` or a list like `Tue,Thu,Sat`. Daily is about 30 deploys (450 credits), more than the Free plan allows.
- In the offseason checks daily but only commits when league data really changed (rosters, matchups, transactions, league settings), which is rare.
- Never commits just because timestamps or the Sleeper-wide trending / % rostered numbers moved. When it does commit, those come along.
- Has a **Commit even if nothing important changed** box when run by hand.

If a build has no cached data yet (like the very first preview), `build:deploy` fetches it once from Sleeper. Otherwise deploys use the committed data and never call the API.

Vercel works too: import the repo, set the build command to `npm run build:deploy` and the output folder to `dist`. For GitHub Pages, set `SITE_BASE=/chisai-fantasy/` when building.

## Later: editorial posts from WordPress

The plan leaves room for a headless WordPress (via [WPGraphQL](https://www.wpgraphql.com/)) for things like weekly recaps or trade-deadline posts. That would be a new data step (fetch posts from the GraphQL endpoint at build time) plus a `Posts` component and a `/news/` page. Nothing else needs to change, since the Sleeper pages don't depend on it.

## Settings

| Env variable | Default | Purpose |
| --- | --- | --- |
| `SLEEPER_LEAGUE_ID` | `1396664234179305472` | The current season's league. Update it when the league renews for a new season. |
| `DATA_DIR` | `data` | Where raw data is read from and written to. |
| `SITE_BASE` | `/` | Base path, if the site is not served from the root of its domain. |
| `SITE_URL` | – | Full site URL, used for canonical links if set. |

When Sleeper renews the league for a new season it gets a new league ID. Update `LEAGUE_ID` in `scripts/lib/config.mjs` (or set `SLEEPER_LEAGUE_ID`) and the old seasons are still found through `previous_league_id`.
