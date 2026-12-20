# Boston Sports Calendar

A TypeScript Cloudflare Worker that combines Boston Celtics, Boston Bruins, Boston Red Sox and New England Patriots games into one continuously refreshed iCalendar subscription named **Boston Sports**.

The Worker refreshes schedules on a six-hour UTC cron. A single KV snapshot stores the current calendar, source status and durable event identities. Subscription requests only read that snapshot. The calendar includes 30 days of past games and 400 days of published future games, with UTC start times, date-only tentative games, transparent availability, and no default alarms.

Refreshes use provider HTTP validators when supported and exact content fingerprints to reuse verified source games. A changed date window or pending authoritative absence still triggers reconciliation. Parsed source caches and the public calendar are written together in KV.

## Status

The implementation is locally validated. Public deployment is pending source permissions and Cloudflare authentication. See [source validation and limitations](docs/sources.md) before activating recurring fetches or publishing the feed. No paid resources have been created.

## Development

Node.js 24 was used for validation. Install the locked dependencies and run the offline tests, including Worker runtime integration tests.

```sh
npm ci
npx wrangler types --include-runtime=false
npm run typecheck
npm test
npm run build
```

Wrangler generates project bindings in `worker-configuration.d.ts`. Runtime types come from `@cloudflare/workers-types`. Local Workers tests open a loopback socket and use synthetic fixture data instead of calling the schedule providers.

### Local bootstrap and live verification

After reviewing the source permissions, start a local Worker with a separate, automatically provisioned local KV namespace. The following one-time smoke test exercises the real source adapters.

```sh
npm run dev
```

In another terminal:

```sh
curl -i 'http://localhost:8787/boston-sports.ics'
curl -i 'http://localhost:8787/__scheduled?cron=15%20*/6%20*%20*%20*'
curl -i 'http://localhost:8787/health'
curl -I 'http://localhost:8787/boston-sports.ics'
curl -fsS 'http://localhost:8787/boston-sports.ics' -o /tmp/boston-sports.ics
npm run verify -- /tmp/boston-sports.ics
```

The first request returns 503 if no verified snapshot exists. The local cron route starts an asynchronous refresh, so poll `/health` until it returns `ok` or the logs report a source failure. The verification script independently parses the ICS, checks event structure/UIDs and UTF-8 folding, prints per-league counts and the next published event, and calculates the body ETag.

Check conditional requests using the ETag printed by the verification script.

```sh
ETAG=$(curl -fsSI 'http://localhost:8787/boston-sports.ics' | awk 'tolower($1)=="etag:" {sub(/\r$/, "", $2); print $2}')
curl -i -H "If-None-Match: $ETAG" 'http://localhost:8787/boston-sports.ics'
```

Expect HTTP 304 with an empty body. After another identical scheduled refresh, the same ETag and Last-Modified should remain. The local dev server exposes the test-scheduled route only in local development. There is no publicly accessible refresh endpoint in application code.

## Cloudflare deployment

Confirm permission to fetch and republish each provider's schedule metadata, and confirm the selected account plan can handle full refresh CPU use. The source review and local CPU measurements are in [docs/sources.md](docs/sources.md). No upgrade or paid plan is assumed.

With authorized access:

```sh
npx wrangler login
npx wrangler whoami
npm run build
npm run deploy
```

The configuration uses Wrangler automatic KV provisioning. Wrangler creates and binds the production namespace on deploy and may write its ID to `wrangler.jsonc`. Keep the generated binding ID in your deployment configuration, and keep local state separate. Deploy to the same Worker and namespace on subsequent releases so identities and the URL are preserved. The supplied config has no account-specific resource IDs. For CI, use a scoped Cloudflare API token in the CI secret store.

Copy the actual HTTPS Worker URL emitted by Wrangler into `BASE_URL`, with no trailing slash. Monitor startup and the scheduled invocation using:

```sh
npx wrangler tail
```

The trigger runs at minute 15 of hours divisible by six (UTC). Cron propagation can take several minutes, and the first refresh can wait until the next trigger. Until all four teams have succeeded, the Worker returns 503 instead of an incomplete calendar. Monitor the cron in the Cloudflare dashboard. Confirm the real endpoint with:

```sh
curl -i "$BASE_URL/health"
curl -I "$BASE_URL/boston-sports.ics"
curl -fsS "$BASE_URL/boston-sports.ics" -o /tmp/boston-sports.ics
npm run verify -- /tmp/boston-sports.ics
ETAG=$(curl -fsSI "$BASE_URL/boston-sports.ics" | awk 'tolower($1)=="etag:" {sub(/\r$/, "", $2); print $2}')
curl -i -H "If-None-Match: $ETAG" "$BASE_URL/boston-sports.ics"
```

Check home and away opponents and expected counts against the official pages listed in the source review. Review cron execution CPU time and memory in the Cloudflare dashboard. A successful deploy alone does not establish a ready subscription.

## Subscribe

The single subscription URL is `<actual Worker HTTPS origin>/boston-sports.ics`. A `webcal://` equivalent uses the same host and path. Use the actual verified URL from deployment.

- **Apple Calendar on iPhone:** Calendars → Add Calendar → Add Subscription Calendar. Paste the HTTPS URL and subscribe. Choose iCloud when available to sync across devices.
- **Apple Calendar on Mac:** File → New Calendar Subscription. Paste the URL and choose a refresh interval if offered.
- **Google Calendar:** On the web, Other calendars → From URL. Paste the HTTPS URL.
- **Outlook on the web:** Calendar → Add calendar → Subscribe from web. Paste the HTTPS URL.

Subscribe by URL to receive updates automatically. Calendar clients control their own polling frequency. The Worker sends refresh hints, but Google, Outlook and Apple may update on different schedules. Native calendar client testing and public HTTPS testing are pending deployment.

## Where to watch

Game descriptions include published TV and streaming listings, with local blackout guidance based on the optional `VIEWING_ZIP` Worker binding. National channels carried by YouTube TV's Main or Sports plan, streaming services such as Prime Video, Peacock and ESPN+, and applicable local blackout notes appear as the schedule providers announce them. Regional affiliate assignments, subscription entitlements and blackout exceptions may require checking the provider. Games with no published TV listings show `Broadcast details TBD`.

In the Cloudflare Worker dashboard, open **Settings → Variables and Secrets** and add a runtime secret named `VIEWING_ZIP` with your five-digit US ZIP code as its value. A plaintext runtime variable also works, but secrets mask the value in the dashboard. The Wrangler configuration preserves dashboard variables across Git-triggered deployments. For local development, set `VIEWING_ZIP` in the ignored `.dev.vars` file. No ZIP value is required for builds or tests.

The Worker uses the ZIP for league blackout lookups during its scheduled refresh. The code, cached calendar and public health response omit the ZIP. Conditional local viewing guidance is shown if the binding is absent, invalid or a lookup fails.

The next scheduled refresh after deploying this feature updates existing events. The subscription URL and event UIDs are preserved. See [broadcast sources and viewing rules](docs/sources.md#broadcast-and-streaming-listings) for details.

## Operations

- `GET /boston-sports.ics` and `HEAD /boston-sports.ics` serve the cached calendar with a strong SHA-256 ETag, Last-Modified and five-minute HTTP caching. The URL is public and should be usable by native calendar clients without a login.
- `GET /health` returns counts, last refresh attempt, last material calendar change, per-team last successful retrieval and error category. Health returns 503 immediately for a failed team or if any team's last successful retrieval is at least 24 hours old. A previously verified feed continues to return 200. Bootstrap returns 503 for both routes until all four teams have succeeded.
- Edit `triggers.crons` in `wrangler.jsonc` to change the refresh cadence. Keep the interval far longer than the maximum refresh duration and adjust `staleAfterMs` in `src/http.ts` if needed. Use only the cron as the production writer.
- To recover from upstream errors, inspect `npx wrangler tail` and `/health`, then update the affected source adapter and add a small sanitized regression fixture. Each team retains its last good data, so an upstream outage will not erase its fixtures. A complete covering response must omit a specific still-future game twice before cancellation, and suspicious bulk losses are rejected. The last-known-good KV record has no TTL.
- Update endpoint definitions in `src/config/teams.ts`, maintain the allowlist in `src/sources/fetch.ts`, and record the verified source and applicable permissions in `docs/sources.md`. For a provider migration, add verified identity equivalences to `identityMigrations` in `src/refresh.ts` using `identity(game)` from `src/calendar/normalize.ts`. This maps a new `(team, source, sourceId)` to an existing alias and preserves the published UID. Do not match by opponent and date alone; doubleheaders and split-squad games may share both. Unresolved or conflicting mappings retain the previous data until reviewed.
- Cancellation and postponement tombstones retain the old date and immutable UID for 30 days, and a confirmed rescheduled game revives the same UID with a higher sequence. Identity history is kept for at least 800 days beyond the last seen/game date. Do not delete production KV when changing adapters.
- Use Worker observability and optional Cloudflare log alerts for `team-refresh` or `refresh-failed`. Logs contain counts, durations and error categories, without upstream payloads or private subscription tokens.

## Architecture

```text
Cron → four bounded source adapters → normalization and reconciliation
     → deterministic ICS + verification → one KV snapshot:v1
GET/HEAD → KV snapshot → HTTP calendar + validators
GET /health → KV snapshot → status
```

The default config uses Workers KV only. The project does not require a personal calendar account, D1, or external server.
