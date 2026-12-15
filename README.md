# The Crate

A browsable catalogue of my vinyl collection on Discogs ([mirohanna94](https://www.discogs.com/user/mirohanna94/collection)), live at **https://mirohanna94.github.io/The-crate/**.

- **Cover flow:** flip through the covers old-iTunes style.
- **Browse:** group the records by decade, year, genre, home country, city or label.
- **Map:** every artist pinned to their home town.
- **Timeline:** records by original release year.
- **Coloured vinyl:** each disc drawn in its real colour, including marbled, splatter, translucent and glitter pressings.
- **Spotify:** play any record from the page while its disc spins in the turntable bar.

## Updating the site

It refreshes by itself every night at about 3am Toronto time, and only republishes the site when something changed on Discogs. To refresh right away, use the small Refresh from Discogs link at the bottom of the site, or go to **Actions → Refresh from Discogs and deploy → Run workflow**. A run:

1. reads the collection from Discogs;
2. looks up details for any records it hasn't seen before (genres, original year, the artist's home town, a sharp cover);
3. saves that data back into `data/`;
4. rebuilds the page and publishes it to GitHub Pages.

Only new records need lookups, so later runs take a few minutes. The first run takes about 20 minutes while it collects covers from Apple, which allows about 20 searches a minute.

Untick **Pull the latest collection** to only rebuild, for example after editing `data/overrides.json`.

### Where the record list comes from

The workflow tries these sources in order and uses the first one that works:

1. **Discogs API.** This only runs if a `DISCOGS_TOKEN` secret exists. To set it up, generate a token at Discogs → Settings → Developers, then add it in the repo under Settings → Secrets and variables → Actions → New repository secret, named `DISCOGS_TOKEN`. This is the reliable option.
2. **The public collection page.** No token needed, but Discogs often blocks automated visits, so this may fail.
3. **`data/collection.csv`.** Export it from Discogs (Collection → Export) and commit it to the `data` folder.
4. **The last saved list.** The site still builds, just without new records.

The run log says which source it used.

### Spotify matching

Each record's Spotify album is found during the refresh. For reliable matching, create a free Spotify app at developer.spotify.com/dashboard (any name, redirect URI `https://mirohanna94.github.io/The-crate/`, Web API ticked). Then add its Client ID and Client secret as repository secrets named `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`. Without them, the workflow falls back to song.link, which is slow and often blocked on GitHub's servers.

## Fixing things by hand

`data/overrides.json` always wins over anything looked up automatically.

- **`releases`:** keyed by Discogs release id. You can set `title`, `artist`, `year` (original release year), `g` (genre group; the keys are listed under `genres`), `style`, `note` (vinyl description), `cover` (image URL) and `discs` (one vinyl description per disc, in order, for double LPs where the discs differ).
- **`artists`:** an artist's home town as `[city, country, latitude, longitude, 1]`. Use `0` instead of `1` for a guess; guesses show as ≈ on the map.
- **`spotify`:** Discogs release id → Spotify album id, for when the automatic match picks the wrong album.

Artists found automatically through MusicBrainz are saved in `data/cache/places.json` and shown as guesses until you copy them into `overrides.json`.

## Layout

| Path | What it is |
| --- | --- |
| `src/index.html` | The page template |
| `scripts/refresh.mjs` | Pulls and enriches the data (Node 20, no dependencies) |
| `scripts/build.mjs` | Writes `site/index.html` from the template and data |
| `data/collection.json` | The record list from the last refresh |
| `data/overrides.json` | Hand edits |
| `data/cache/` | Saved lookups, so each record is only looked up once |
| `.github/workflows/` | The manual refresh-and-deploy workflow |

To build locally, run `node scripts/build.mjs`, then open `site/index.html`.

## Lyrics

The player's **Lyrics** tab shows Genius's own lyrics embed for the song that's playing. Only Genius song ids are saved (in `data/cache/genius.json`), never the lyrics. To turn it on, add a `GENIUS_TOKEN` secret: create an API client at genius.com/api-clients, generate a client access token, and save it under Settings → Secrets and variables → Actions. The first fill covers about 4,000 songs, so it is spread over a few runs (25 minutes each, set by `GENIUS_MINUTES`).

## Other people's crates

Anyone can open the site, enter their Discogs username (their collection must be public), and get their own crate.
They stay signed in on that device until they sign out (tap the title).

- **Sign-up** goes through a small free Cloudflare Worker, `worker/crate-doorbell.js`, which holds a GitHub key the page can't.
  It checks the Discogs collection and opens a `Crate signup: <name>` issue; the workflow adds them to `data/users.json` and builds
  their crate. While it builds, the site shows a quick version straight from Discogs.
- Each crate is published at `site/u/<name>/` (`data.js`, `details.json`). Lookups are cached per record, so records that several
  people own are only looked up once. Other people's crates refresh about once a day (`scripts/refresh-users.mjs`).
- **Members**: the owner sees everyone who signed up under the title menu → Members, and can remove a crate there.
- **Playback**: Spotify only lets a site control playback for a few accounts the developer adds in the Spotify dashboard, so other
  people's Play opens the album or song in their own Spotify app. People the owner has added can switch on "Full Spotify player"
  in the title menu.
- **Their edits** (cover, vinyl colour, hometown, sort artist) are saved on their own device only.

Setup: deploy the worker, set its secrets and variables (listed at the top of the file), then add a repository **variable**
`CRATE_WORKER` with the worker's address.
