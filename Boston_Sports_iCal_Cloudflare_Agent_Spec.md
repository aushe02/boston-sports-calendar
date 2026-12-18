# Boston Sports Calendar — Cloudflare Worker implementation brief

**Audience:** Codex, Cloudflare coding agent, or any repository-aware implementation agent  
**Goal:** Build, test, and (with authorized Cloudflare access) deploy a low-maintenance service that provides one continuously updated iCalendar subscription for the four major Boston-area men's professional sports teams.  
**Prepared:** 2026-12-17

## 1. Agent instructions

Implement the service described below, not just an example snippet. Inspect the repository first; preserve existing conventions and unrelated code. If the repository is empty, scaffold a TypeScript Cloudflare Worker using Wrangler. Use the simplest architecture that meets the acceptance criteria. Resolve and validate actual upstream feeds before treating them as production dependencies. Do not invent working endpoints, claim a deployment succeeded without evidence, or hard-code a single season's games.

Deliver source code, tests, configuration, a README, and deployment instructions. If deployment credentials and permission are available, deploy and return the actual stable HTTPS subscription URL plus a `webcal://` equivalent. Otherwise, report what remains to be done. Never commit API keys, provider-specific private subscription tokens, Cloudflare credentials, or real account IDs from examples. Do not create paid resources without authorization.

## 2. Product requirements

The user wants **one calendar named `Boston Sports`**, not four separate calendar subscriptions. The default combined feed includes:

| League | Team | Internal key | Sport | Estimated event length (only if no valid upstream end time) |
|---|---|---|---|---|
| NBA | Boston Celtics | `celtics` | Basketball | 2h 30m |
| NHL | Boston Bruins | `bruins` | Hockey | 2h 45m |
| MLB | Boston Red Sox | `redsox` | Baseball | 3h |
| NFL | New England Patriots | `patriots` | Football | 3h 30m |

Include home and away games, scheduled regular-season games, preseason/spring training/exhibition games that are genuine team games, and playoff games once announced. Do not include league-wide events, ticket-sale deadlines, advertisements, reminders, bye weeks, hypothetical playoff matchups, or all-star events that are not games involving the actual team. If a named matchup is still tentative, clearly label it. Do not invent future opponents or kickoffs. No scores, alerts, ticket affiliate links, or commentary are required for v1.

The calendar must roll into each new season without the user resubscribing or manually changing the URL. Preserve game identity across schedule changes, including flex scheduling, postponements, doubleheaders, and daylight saving time. Prefer full team names so the calendar is clear on a phone. Default display examples (illustrative, not actual fixtures):

```text
🏀 Celtics vs. Knicks
🏒 Bruins @ Canadiens
⚾ Red Sox vs. Yankees
🏈 Patriots @ Bills
```

Use `vs.` when the Boston team is home, `@` when away; explicitly mark neutral-site games when known. Include league/team categories and venue, city, opponent, home/away, season type, and official game/schedule URL where available. Broadcast information is optional and must be omitted when not supplied reliably. Do not add VALARM by default; the subscriber's calendar app can manage reminders.

## 3. Architecture

```mermaid
flowchart TD
    A[Four validated team schedule sources] --> B[Scheduled Cloudflare Worker]
    B --> C[Parse and normalize source events]
    C --> D[Validate, reconcile stable IDs, retain last known good data]
    D --> E[Generate one RFC 5545 calendar]
    E --> F[Workers KV: current verified snapshot]
    F --> G[GET /boston-sports.ics]
    G --> H[Apple Calendar / Google Calendar / Outlook]
```

### Technology decisions

- Cloudflare Workers, TypeScript, Wrangler, standard Fetch API, and Workers KV.
- A single periodic writer: Cron Trigger on `15 */6 * * *` (UTC, every six hours). Make this configurable. No external network calls on normal calendar subscription requests.
- Serve the previous successful snapshot if an upstream source fails. A single KV record containing both the calendar and refresh state is sufficient for a personal subscription; update it only after validating a complete candidate snapshot. KV is eventually consistent, which is acceptable for a sports calendar synced periodically. Design the scheduler to stay well below the interval and do not expose concurrent public writers. If concurrent writers become necessary, coordinate them through a Durable Object before publishing.
- No D1, external server, user database, frontend framework, OAuth connection to personal calendars, or Google Calendar API is required. Subscribers use their calendar application's native URL subscription feature.
- Use a maintained iCalendar-capable parsing library (e.g. evaluate `ical.js`) and validate Worker bundling, timezone handling, and fixture compatibility. A tested compact serializer or compatible library may generate the normalized feed. Do not parse raw ICS with regex or naïvely concatenate four complete VCALENDAR documents.
- For schedule JSON, use runtime schema validation and separate adapters per provider. Validate actual response shapes rather than trusting examples.

## 4. Upstream source discovery and validation

Prefer official ongoing ICS subscription feeds where available and usable with ordinary server-side HTTPS requests under provider terms. A static downloadable file is not the same as a subscription. Do not build around email signup flows, OAuth-linked calendars, private per-subscriber links, expired season exports, or bypassing access controls. Third-party calendars may be used only if redistribution and automated fetching are allowed. Verify these sources before choosing a primary source per team:

| Team | Official starting point | Candidate direct feed / practical JSON alternative |
|---|---|---|
| Celtics | https://www.nba.com/celtics/schedule/download | `https://cdn.nba.com/teams/calendars/celtics.ics` is a reported candidate; test actual response and whether it rolls seasons. If unusable, investigate the ESPN NBA team schedule endpoint for Celtics (`teams/2/schedule`) and confirm the team ID. |
| Bruins | https://www.nhl.com/bruins/schedule and https://ecal.com/nhl-2026-27-schedule-calendar-sync/ | Discover the official Bruins subscription URL. If unsuitable, evaluate `https://api-web.nhle.com/v1/club-schedule-season/BOS/now` and explicit season IDs (e.g. `20262027`). Confirm returned `games`, season boundaries, and statuses. |
| Red Sox | https://www.mlb.com/redsox/schedule/downloadable-schedule | Discover the official live subscription. If unsuitable, evaluate `https://statsapi.mlb.com/api/v1/schedule?sportId=1&teamId=111&startDate={YYYY-MM-DD}&endDate={YYYY-MM-DD}`. Confirm team ID and query range. |
| Patriots | https://www.patriots.com/schedule/schedule-sync | Discover the official live subscription. If unsuitable, evaluate `https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/17/schedule` with validated season and season-type query parameters. Confirm team ID, preseason, regular season and postseason coverage. |

Potential ESPN NBA endpoint: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/2/schedule`. The JSON interfaces above are integration candidates, not guaranteed supported public contracts. Do not use a fallback that silently omits an entire season type. Verify each source against its official schedule page. Source discovery is a build task, not a runtime requirement to scrape web pages on every refresh.

### Validation checklist per team

1. Resolve subscription links from official team/league pages. Convert `webcal://` to HTTPS only when it resolves to the exact same public resource. Do not mistake a webpage, redirect to login, or HTML error for calendar data.
2. Fetch from a Cloudflare Worker environment (not just a browser). Confirm HTTPS, success status, sane response size, parseability, team name, game count, dates, timezone and future events when applicable.
3. Check two or more known home and away games, current/next season availability, postseason and preseason behavior, and whether schedule changes preserve IDs. During an offseason, a valid empty future schedule is possible, but an unexplained total wipe of previously known games is not.
4. Check source terms for automated retrieval and republication; honor retry guidance/limits. If a public feed cannot be used legitimately, choose a permitted alternative or ask for a permitted schedule source rather than scraping protected data.
5. Put chosen URLs and adapter types in `src/config/teams.ts` or controlled environment variables; keep a `docs/sources.md` record of resolved URLs, ID conventions, permissions/terms review, sample verification, response schema, coverage, date tested, and limitations. Avoid publishing personalized tokens even in diagnostics.
6. Prefer one primary adapter per team. Optional fallback adapters must use explicit ID reconciliation; never combine two provider results blindly. If a fallback cannot reliably match existing IDs, keep last known good data and raise a diagnostic rather than generating duplicates.

The official pages and technical references listed at the end were located during preparation. Direct candidate feeds and APIs have **not** been live-tested from the deployment environment. Confirm them as the first implementation task.

### Season handling

- Maintain an output window of approximately 30 days of past games through 400 days of future games, whenever those schedules have actually been published. Define boundaries as dates in `America/New_York`, then convert timestamps appropriately. Never synthesize missing future schedules.
- Query all provider seasons overlapping the window, respecting provider-specific season naming (e.g. NBA/NHL seasons spanning two years, NFL season tagged by start year, MLB calendar year). Probe next season only as appropriate; an unpublished next-season response must not erase current-season games.
- For date range endpoints, split oversized requests into provider-supported ranges. For season endpoints, query applicable season types or alternatives verified to cover them. NFL playoff and January game dates may belong to the prior start year. Keep past games until they naturally age out of the retention window.

## 5. Recommended repository structure

```text
boston-sports-calendar/
  src/
    index.ts                # handlers for HTTP and cron
    config/teams.ts         # team metadata, adapter selection, durations
    sources/types.ts        # adapter interface and validated source types
    sources/ics.ts          # generic ICS adapter
    sources/mlb.ts          # optional MLB JSON adapter
    sources/nhl.ts          # optional NHL JSON adapter
    sources/espn.ts         # optional NBA/NFL JSON adapter
    calendar/normalize.ts   # common schema and date/status validation
    calendar/reconcile.ts   # deduplication, revision tracking, missing events
    calendar/render.ts      # iCalendar generator
    refresh.ts              # load -> fetch -> reconcile -> validate -> publish
    storage.ts              # KV snapshot repository
    http.ts                 # conditional requests, responses, routing
  tests/
    fixtures/               # sanitized snippets or synthetic test data
    adapters.test.ts
    normalize.test.ts
    reconcile.test.ts
    render.test.ts
    refresh.test.ts
    worker.test.ts
  docs/sources.md
  package.json
  tsconfig.json
  wrangler.jsonc
  README.md
  .gitignore
```

Design adapters with a shared interface; implement only the JSON adapters actually selected during discovery (others may be added later). Add no unused infrastructure solely to satisfy the example layout.

```ts
type TeamKey = 'celtics' | 'bruins' | 'redsox' | 'patriots';
type GameStatus = 'scheduled' | 'tentative' | 'postponed' | 'cancelled' | 'completed';

type GameStart =
  | { kind: 'timed'; startUtc: string; endUtc?: string }
  | { kind: 'date-only'; date: string }; // YYYY-MM-DD, confirmed calendar date

interface Game {
  team: TeamKey;
  league: 'NBA' | 'NHL' | 'MLB' | 'NFL';
  source: string;
  sourceId: string; // upstream UID or canonical game identifier
  season: string;
  seasonType?: 'preseason' | 'regular' | 'postseason' | 'exhibition';
  opponent: string;
  opponentId?: string;
  designation: 'home' | 'away' | 'neutral' | 'unknown';
  start: GameStart;
  venue?: string;
  city?: string;
  gameUrl?: string;
  broadcast?: string;
  status: GameStatus;
  upstreamUpdatedAt?: string;
}

interface FetchResult {
  team: TeamKey;
  games: Game[];
  coverage: { from: string; to: string; complete: boolean }[];
  fetchedAt: string;
  etag?: string;
  lastModified?: string;
  notModified?: boolean;
}

interface ScheduleAdapter {
  fetchSchedule(team: TeamKey, from: string, to: string): Promise<FetchResult>;
}
```

Use coverage to distinguish an authoritative complete response from a partial season/page response and from unpublished seasons. Conditional upstream requests are optional when the provider offers ETag or Last-Modified; `304` must reuse stored data.

## 6. Calendar correctness and updates

### Event identity

- The public event `UID` must be immutable across refreshes and independent of start time, title, venue, and URL. For a stable primary source identifier, generate e.g. `nhl-<canonical-game-id>@boston-sports-calendar` (use a fixed configured UID domain, never the request host). For an ICS source, namespace the original UID by team and hash it if necessary. Persist the mapping from `(team, provider, upstreamId)` to the canonical public UID. A replacement provider or changed provider UID needs a one-time migration/reconciliation; do not replace every calendar event.
- Deduplicate by provider ID, then only by a verified unambiguous equivalent game identifier. An opponent/date match is insufficient: MLB doubleheaders may have identical teams and dates. Do not discard legitimate simultaneous or overlapping games across sports.
- Preserve revisions per public UID: first published `DTSTAMP` and `LAST-MODIFIED` use the initial publication time; increment `SEQUENCE` and change timestamps only for material changes to emitted fields. Keep sequence stable on identical refreshes. No generated `now()` timestamp on every HTTP request.
- If a game is postponed and has a new confirmed time, update the **same UID**; if no date is known, avoid inventing a new start time or representing the old time as confirmed. If a formerly published game has no replacement date, emit a `STATUS:CANCELLED` tombstone on the old datetime with a postponed/rescheduling note, then revive the same UID at the rescheduled time with a higher sequence. For explicit cancellations retain the tombstone for a reasonable period (default 30 days from recorded cancellation, or until aged out after at least that period). Never convert an unavailable source response into mass cancellations.
- Authoritative absence may be handled after two successive successful, complete covering fetches; keep outstanding games and flag suspicious bulk drops for operator review. Treat missing coverage as unknown, not deleted. Completed events age out normally; expired cancellation tombstones are removed after retention. Keep identity records for retained or potentially reactivated games; prune only safely beyond the supported horizon.

### Dates and times

- Parse `DTSTART`, `DTEND`, `DURATION`, `VALUE=DATE`, timezone parameters, and upstream `VTIMEZONE` if dealing with ICS. Use a proper parse library and verify timezone resolution. Reject ambiguous floating times unless the provider's documented timezone is known; do not assume unrelated source times are Boston local time.
- Normalize confirmed timed games to UTC, emit `YYYYMMDDTHHMMSSZ`, and use an actual end time when supplied, otherwise a sport-specific estimated end. In descriptions say that the end time is estimated. Never convert a valid published midnight kickoff into TBD just because it is midnight; trust an explicit provider time-valid flag or documented placeholder.
- If the source confirms the date but not start time, publish `DTSTART;VALUE=DATE:YYYYMMDD` and `DTEND;VALUE=DATE:` with the next calendar date (exclusive); append ` (Time TBD)` and emit tentative status. Convert the same UID to timed once updated. If the date itself is unknown and there is no previous event, do not publish a fake all-day game.
- Test both spring and fall DST transitions, west-coast games, and games beginning on the next UTC date relative to Boston local date. Calendar applications will show UTC events in the user's selected timezone.

### Serialization requirements

Generate a single valid `VCALENDAR` with `VERSION:2.0`, permanent `PRODID`, `CALSCALE:GREGORIAN`, and one `VEVENT` per retained game. Use `X-WR-CALNAME:Boston Sports` as a client hint; optionally `X-WR-TIMEZONE:America/New_York`, and `X-PUBLISHED-TTL:PT6H` / `REFRESH-INTERVAL;VALUE=DURATION:PT6H` as refresh hints, not guarantees. Omit meeting-invitation semantics and organizer/attendee fields. Never forward upstream tracking or alarm data by default.

Output CRLF, terminate with CRLF, escape RFC 5545 text (backslash, newline, comma, semicolon), and fold lines to at most 75 UTF-8 octets including continuation whitespace without splitting a multi-byte character. Prevent ICS property injection from delimiters/newlines in upstream text. Validate the generated calendar with an independent parser and enforce max output size. Sort deterministically by date/time and UID. Use `TRANSP:TRANSPARENT` so sports games do not mark personal work schedules busy unless the user later changes this default.

Example (illustrative fictional game; real serializer must fold long lines):

```ics
BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Boston Sports Calendar//US-EN
CALSCALE:GREGORIAN
X-WR-CALNAME:Boston Sports
X-WR-TIMEZONE:America/New_York
BEGIN:VEVENT
UID:nba-example-123@boston-sports-calendar
DTSTAMP:20261217T120000Z
LAST-MODIFIED:20261217T120000Z
SEQUENCE:0
DTSTART:20270310T233000Z
DTEND:20270311T020000Z
SUMMARY:🏀 Celtics vs. Knicks
DESCRIPTION:NBA regular season\nEnd time estimated.
LOCATION:TD Garden\, Boston\, MA
CATEGORIES:NBA,Boston Celtics
STATUS:CONFIRMED
TRANSP:TRANSPARENT
END:VEVENT
END:VCALENDAR
```

## 7. Refresh and storage behavior

Maintain one versioned KV record under `snapshot:v1` containing `calendar` (serialized ICS), `etag` (strong SHA-256 of exact UTF-8 feed content), `calendarModifiedAt`, `lastRefreshAttemptAt`, per-team `lastSuccessfulFetchAt`, source validators, coverage, normalized games, UID/alias mappings, per-event revisions, consecutive authoritative absences, and last error category. Store only necessary parsed state, not unbounded raw fetch bodies. Keep calendar bytes and corresponding revision metadata together. Keep the snapshot well under the currently applicable KV value limit. Do not expire the last-known-good record.

Refresh algorithm:

1. Read existing snapshot. Resolve the source-specific rolling date/season windows.
2. Fetch four primary sources in parallel with bounded global concurrency (e.g. 4), timeout (e.g. 10 seconds each), conditional requests where supported, size limits and at most one retry on transient errors with jitter and respect for `Retry-After`. Do not retry ordinary 4xx, parse errors, or authentication failures indefinitely.
3. Validate each team's response and coverage independently. If a source returns HTML, malformed ICS/JSON, wrong teams, implausibly low game counts, duplicate/conflicting identities, unsafe values, or a suspicious loss of future games, retain that team's previous good data and error metadata. Detect explicit confirmed cancellations separately from missing/incomplete data. Successful teams may update while failed teams remain stale.
4. Reconcile revisions, carry forward still-valid games outside newly fetched coverage, trim by retention rules, and produce a candidate complete combined feed. An initial cold-start snapshot should publish only after all four sources have succeeded at least once; on partial initial success, store progress privately in a non-public bootstrap state or retry next cron, but serve 503 until complete. Legitimate offseason zero games can qualify with verified coverage.
5. Serialize deterministically, verify parseability and all required invariants, then write one snapshot. Preserve calendar ETag and calendar modification time if feed bytes are unchanged; refresh metadata may still update. If validation or storage fails, do not overwrite the previous public calendar.
6. Record structured logs: per-team result, number of games, status class, stale age, duration, and error categories. Do not log secrets, raw request tokens or full feeds.

Make the refresh run bounded and verify memory/CPU/subrequest limits in the target Worker plan. A six-hour schedule means roughly four refresh runs per day, normally four or somewhat more upstream requests per run depending on season queries, and only a few writes per day. This is intended to be free-tier-friendly for personal use, not a guarantee of future pricing. Check current quotas and provider terms before deployment. If the selected plan cannot handle the parser, evaluate an efficient alternative before upgrading.

## 8. HTTP API

| Method | Path | Behavior |
|---|---|---|
| GET, HEAD | `/boston-sports.ics` | Stable combined calendar subscription. HEAD returns same applicable headers without body. |
| GET | `/` | Minimal HTML or text with calendar name, subscription link, teams, and instructions. Optional but useful. |
| GET | `/health` | Minimal JSON status for monitoring, no source tokens/credentials. |
| Other | Unknown paths | 404; unsupported methods return 405 with Allow. |

The subscription endpoint must not redirect to an HTML registration page, set cookies, depend on a browser, or require a Cloudflare Access challenge/login. An unlisted public URL is acceptable for this personal calendar; no personal data should appear in it. If the user requires a private feed later, discuss a revocable high-entropy URL and client compatibility separately; do not claim a secret URL is strong authentication.

Example response headers:

```http
Content-Type: text/calendar; charset=utf-8
Content-Disposition: inline; filename="boston-sports.ics"
Cache-Control: public, max-age=300
ETag: "<sha256>"
Last-Modified: <HTTP-date of last material calendar change>
X-Content-Type-Options: nosniff
```

Support `If-None-Match` including matching lists/weak comparison for GET/HEAD and `*`, return 304 with no body and applicable headers. If no `If-None-Match`, support valid `If-Modified-Since`. Do not set changing cache validators on normal requests. Use 503 with `Retry-After` and plain text if there is no fully verified calendar. Do not emit an empty ICS that could delete subscribers' events. If any team becomes stale, continue serving last-known-good games and expose the degradation in `/health`; avoid auto-expiring the existing data because of a temporary provider outage.

Example health response structure:

```json
{
  "status": "ok",
  "calendarLastChangedAt": "2026-12-17T12:00:00Z",
  "lastRefreshAttemptAt": "2026-12-17T12:15:00Z",
  "teams": {
    "celtics": { "status": "ok", "eventCount": 0, "lastSuccessfulFetchAt": "..." },
    "bruins": { "status": "ok", "eventCount": 0, "lastSuccessfulFetchAt": "..." },
    "redsox": { "status": "ok", "eventCount": 0, "lastSuccessfulFetchAt": "..." },
    "patriots": { "status": "ok", "eventCount": 0, "lastSuccessfulFetchAt": "..." }
  }
}
```

The example counts are placeholders. Return `503` for health when no complete snapshot exists; use `degraded` plus HTTP 503 for stale/missing teams according to a documented threshold (e.g. 24 hours); still serve a valid calendar with HTTP 200 when a previously good snapshot exists. Configure optional Cloudflare log alerts rather than adding an external notification service initially.

### Security controls

- Only static allow-listed HTTPS upstream hostnames/paths; no user-supplied fetch URLs, query-driven proxy, or arbitrary redirects. Validate redirect targets and cap redirect count. Avoid private IP/localhost destinations. Set response-size limits during streaming rather than buffering unbounded files. No unaudited executable source code from providers.
- Treat source fields as untrusted, escape output, validate `Game` data, and avoid copying HTML to descriptions. Use plain text venue and description.
- A public GET must not cause a refresh or write to storage. Use Cloudflare request protections only as needed, and do not challenge native calendar clients.
- No public `/refresh` endpoint by default. Use cron or a scoped authenticated operator action if explicitly requested. Keep secrets in Cloudflare secrets only.

## 9. Wrangler configuration and deployment

Example `wrangler.jsonc` (validate current Wrangler schema and choose the implementation's compatibility date at scaffold time):

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "boston-sports-calendar",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-17",
  "kv_namespaces": [
    { "binding": "CALENDAR_KV", "id": "REPLACE_WITH_DEPLOYMENT_NAMESPACE_ID" }
  ],
  "triggers": { "crons": ["15 */6 * * *"] },
  "observability": { "enabled": true }
}
```

Use a current supported compatibility date rather than leaving a future/inapplicable value. Create the KV namespace or use verified current Wrangler automatic provisioning. Do not commit an unresolved placeholder config as deployable. Keep production and preview/local state separate. Suggested module entrypoint:

```ts
export interface Env {
  CALENDAR_KV: KVNamespace;
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(refreshCalendar(env));
  },
} satisfies ExportedHandler<Env>;
```

Typical commands (confirm current versions/options before running):

```bash
npm install
npx wrangler types
npm run typecheck
npm test
npx wrangler dev --test-scheduled
# In a second terminal, invoke local scheduled handler with the current Wrangler test route:
curl 'http://localhost:8787/__scheduled?cron=15%20*/6%20*%20*%20*'
curl -i 'http://localhost:8787/boston-sports.ics'

# With authorized Cloudflare access only:
npx wrangler login                         # interactive local setup, if needed
npx wrangler kv namespace create CALENDAR_KV # unless using supported auto-provision
# Insert returned namespace ID in Wrangler config if required.
npx wrangler deploy
```

For CI, use an authorized scoped Cloudflare API token through CI secret storage, not a global key. Confirm live cron propagation and initial bootstrap; deployment itself does not guarantee the first calendar already exists. If first cron is pending, report a 503 as expected initialization and provide steps to verify at the next scheduled run. Do not tell the user a live subscription is ready until a real nonempty, parseable combined feed has been returned and all four team sources verified (including valid offseasons). Optional custom domain, e.g. `calendar.example.com`, is entirely a user choice. Do not assume the user owns any suggested domain.

## 10. Subscribing to the completed calendar

Return a single stable URL after deployment. The following are illustrative placeholders, **not real links**:

```text
https://boston-sports-calendar.<account-subdomain>.workers.dev/boston-sports.ics
webcal://boston-sports-calendar.<account-subdomain>.workers.dev/boston-sports.ics
```

- **Apple Calendar on iPhone:** Open the Calendar app, choose Calendars → Add Calendar → Add Subscription Calendar, enter the HTTPS subscription address, continue and subscribe. If available choose the iCloud account so the subscription can sync across Apple devices. A `webcal://` link may also open the subscription flow.
- **Apple Calendar on Mac:** File → New Calendar Subscription; paste HTTPS URL and choose the preferred refresh interval where available.
- **Google Calendar:** On the web, use Other calendars → From URL and paste the HTTPS URL (not a downloaded `.ics` file).
- **Outlook on the web:** Calendar → Add calendar → Subscribe from web; paste HTTPS URL.

The Worker updates its data every six hours, but calendar clients decide when to poll. Google, Outlook and Apple may cache or delay updates; the Worker cannot force external clients to refresh immediately. Calendar refresh hints are not contractual. This is a subscription, not a one-time file import. Do not ask the user to grant calendar account access.

## 11. Test plan and acceptance criteria

Use fixture-backed unit and integration tests, including a Worker runtime test setup (evaluate Cloudflare's current Vitest Workers integration). Tests must run without network by default; place optional live smoke tests behind a separate script or environment setting. Do not distribute full copyrighted provider payloads as fixtures; use small permitted examples or synthetic records.

| Case | Pass condition |
|---|---|
| Four sports / home and away | Single VCALENDAR, all verified eligible games from all four teams, correct summaries, categories and home/away. |
| Identical refresh | Same exact ICS bytes, ETag, UID, DTSTAMP, LAST-MODIFIED and SEQUENCE. |
| Changed start and venue | Existing UID retained; fields changed and revision incremented once. |
| Duplicate source rows / cross-provider migration | Duplicate representation reconciled safely; overlapping games and doubleheaders remain separate. |
| Time TBD | Date-only event with exclusive end date; no fake time; same UID after confirmation. |
| Postponement / explicit cancellation | Correct tentative/cancelled representation and durable UID through reschedule. |
| Missing/incomplete coverage | No deletion based on failed or partial source response. |
| Malformed data, 429, 5xx, timeout, redirect | Other valid teams update; affected team retains last-known-good; diagnostics show failure. |
| One source unexpectedly empty | No destructive wipe; distinguish confirmed offseason with no new fixtures. |
| All sources fail | Existing combined feed remains available and valid. |
| First incomplete refresh | 503; not an empty or silently incomplete subscription. |
| Season rollover | Next published season appears in the same feed URL; valid postseason retained. |
| DST / UTC crossing / all-day ends | Calendar parsing and local date/time are correct. |
| UTF-8 and escaping | Emoji, punctuation, long descriptions, newline injection, folding and CRLF round-trip correctly. |
| RFC structure | Exactly one VCALENDAR, unique per-game UIDs, valid VEVENT requirements and time bounds. |
| Conditional HTTP | GET/HEAD headers correct; 304 on matching ETag; changed feed returns 200 with new ETag. |
| No client-side refresh write | Repeated public requests do not fetch provider schedules or modify KV. |
| Privacy / unsafe redirects | No secrets, no unexpected host requests, no public write endpoints. |
| Live deployment | Actual HTTPS `text/calendar` response, independent parse succeeds, expected event counts/next games for each team match official schedule, cron runs successfully, native calendar subscription works where tested. |

README must state exact commands to run tests locally, bootstrap, deploy, verify health, see logs (`npx wrangler tail` or current equivalent), subscribe, update sources, recover from adapter breakage, and adjust the cron. Include live smoke test instructions using `curl -I`, `curl` to file, a parser, and an ETag conditional request. Where manual client testing is not possible, record that limitation rather than claiming it passed.

## 12. Definition of done / agent final report

- [ ] All four production sources located, verified and documented with appropriate usage permissions.
- [ ] Cloudflare Worker scaffold and production code implemented in TypeScript.
- [ ] Single valid combined calendar with stable event identity and timezone-correct scheduling.
- [ ] Last-known-good fallback, refresh scheduler, validation, monitoring, and deterministic caching implemented.
- [ ] Tests pass; results and any untested live cases recorded.
- [ ] Deployment instructions and operational README complete.
- [ ] If authorized, Worker and KV deployed and actual subscription endpoint verified. Return its exact HTTPS and webcal URLs, last successful refresh time, per-team event counts and any stale/missing sources.
- [ ] No unnecessary paid services, hard-coded season, credentials, or manual resubscription requirement.

Do not silently expand scope beyond the four teams. To support additional teams (e.g. New England Revolution, Boston Fleet, Boston Legacy FC) later, add a team registry entry, verified adapter, normalization tests and an explicit configuration change while keeping the combined URL stable.

## 13. References for implementation

Official team/league schedule discovery:

- Celtics official calendar subscription: https://www.nba.com/celtics/schedule/download
- NBA calendar help: https://support.watch.nba.com/hc/en-us/articles/42701077319703-Download-the-NBA-Schedule-to-your-Calendar
- Bruins team schedule: https://www.nhl.com/bruins/schedule
- NHL calendar provider description: https://ecal.com/nhl-2026-27-schedule-calendar-sync/
- Red Sox official calendar: https://www.mlb.com/redsox/schedule/downloadable-schedule
- Patriots official schedule synchronization: https://www.patriots.com/schedule/schedule-sync

Candidate data interfaces (community documentation, not official uptime guarantees):

- NBA direct feed candidate listing: https://schedulecaddie.com/how-to/nba-schedule-on-phone-calendar/
- NHL team schedule endpoint reference: https://py.sportsdataverse.org/docs/nhl/reference/nhl_api_web/club
- MLB schedule endpoint: https://github.com/toddrob99/MLB-StatsAPI/wiki/Endpoints
- ESPN NFL team schedule: https://py.sportsdataverse.org/docs/nfl/reference/site/team

Technical references:

- iCalendar RFC 5545: https://datatracker.ietf.org/doc/html/rfc5545
- Cloudflare Cron Triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/
- Wrangler configuration: https://developers.cloudflare.com/workers/wrangler/configuration/
- KV namespace setup: https://developers.cloudflare.com/kv/concepts/kv-namespaces/
- KV consistency: https://developers.cloudflare.com/kv/concepts/how-kv-works/
- KV limits: https://developers.cloudflare.com/kv/platform/limits/
- Cloudflare Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/

Review current documentation, permissions and live endpoint behavior during implementation. The goal is a dependable personal schedule subscription, not a commercial sports data redistribution service.
