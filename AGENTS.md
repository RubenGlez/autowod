All `waitForNetworkIdle` calls use `{ timeout: 5000 }.catch(() => {})` — WODBuster keeps long-polling connections open that prevent the network from going fully idle.

WODBuster removed the Turnstile captcha from the login page (June 2026) and AutoWOD no longer has any captcha-solving code (2Captcha support was removed after 2.2.0). Chrome is the system Google Chrome (GitHub's Ubuntu runners ship it), found by `src/services/browser.ts` through `puppeteer-core`; it downloads Chrome stable only when none is installed. `PUPPETEER_SKIP_DOWNLOAD` is set in the workflows.

Since Nov 2026 Cloudflare challenges `/athlete/*` (reservas.aspx and the `/athlete/handlers/*.ashx` JSON endpoints answer 403 `cf-mitigated: challenge`). Bookings go through the handlers (`src/services/api.ts`: `LoadClass.ashx`, `Calendario_Inscribir.ashx`, `Calendario_Avisar.ashx`) via `fetch` inside the logged-in page. When a handler is challenged, the bot opens reservas.aspx, lets the check clear (`src/services/cloudflare.ts` waits up to 60s and clicks the Turnstile box), then retries with the `cf_clearance` cookie. Chrome runs with a real window under Xvfb in CI (`src/services/display.ts`), with no faked User-Agent and no `--enable-automation` flag. The old click-the-buttons flow is the fallback.

Scheduling: GitHub starts scheduled runs hours late, so `daily-reservation.yml` fires every 2h (`23 1-23/2 * * *`). A `gate` job runs `src/gate.ts` on plain Node (type stripping, no imports beyond `node:` builtins, so it needs no `pnpm install`) and lets the run through only within 5h before `BOOKING_TIME` (Europe/Madrid) or 10 min after it. Manual runs (`workflow_dispatch`, no inputs) always book right away. The `book-session` job (concurrency group `reservation-scheduled`) passes `WAIT_UNTIL` and `OPENING_AT` to `src/index.ts`, which sleeps until `PREWARM_MS` (5 min) before, logs in, clears Cloudflare (`ensureApiAccess`), then `waitForOpening` syncs with `SegundosHastaPublicacion` and polls `LoadClass` every `POLL_EVERY_MS` (750 ms) from 1.5 s before, without `withClearance` (a challenge or non-JSON answer stops polling and hands over to booking). Booking order: the day that just opened first, then the rest; days already in `booking-state.json` (`{ bookings, checkedAfter }`; the 2.x flat map still loads) are skipped, and a run whose `OPENING_AT` is not later than `checkedAfter` stops before launching Chrome. The gate job also calls `PUT …/workflows/daily-reservation.yml/enable` (needs `actions: write`, gate job only) to stop GitHub's 60-day inactivity disable.

<!-- doctier:begin -->
## Project context

Managed by doctier — do not edit between the markers.

Read these for project context:

- `.rubstack/engineering/architecture.md`
- `.rubstack/engineering/implementation-plan.md`
- `.rubstack/product/product.md`
- `.rubstack/product/roadmap.md`
<!-- doctier:end -->

## Release

There is no deploy step. The bot runs from GitHub Actions on a cron schedule (`daily-reservation.yml`); merging to `main` is what reaches production. "Shipping" means cutting a release: keep `package.json` `version` in sync, add a `CHANGELOG.md` entry, then create an annotated `vX.Y.Z` tag and push it. No tag-triggered pipeline exists, so a tag is a marker, not a trigger.

Remembered browser: every run used to be a fresh Chrome profile, so WODBuster asked "Recordar este dispositivo" and emailed the user about a new login each time. `src/services/session.ts` saves WODBuster's cookies (all domains via `browser.cookies()`, minus `cf_clearance`/`__cf_bm`, minus expired) to `wodbuster-session.enc` after login and again after booking, and `src/index.ts` restores them before opening the login page: WODBuster redirects a still-valid session from `login.aspx` to the gym's site (through a Cloudflare check on `/user`), which means the login is skipped; if the form shows, the normal login runs (and should no longer get the device question). An unexpected page, or a skipped login the booking API rejects, deletes all cookies and logs in from scratch. Don't open `wodbuster.com/user/` to test the session: with restored cookies it landed on `wodbuster.com/` (run 49492872194). The file is AES-256-GCM, key = scrypt(PASSWORD, salt = sha256(EMAIL)), because Actions caches of public repos can be restored by pull-request runs, forks included, which don't get secrets. Any read/decrypt failure falls back to a normal login. The workflow restores/saves it with `actions/cache` (`wodbuster-session-<os>-<run_id>`, same pattern as `booking-state`). Log cookie names only, never values.

Settings (3.0): `src/settings.ts` is the only place that reads the user's settings: `EMAIL`, `PASSWORD` and `MONDAY`…`SUNDAY` (`HH:MM` or `HH:MM|Class`; `normalizeClockTime` also takes `18.30`, `18h30`, `9`). Errors (unreadable time, no day, missing secret) fail the run before Chrome starts; `describeSettings` writes the "Your settings" block to the job summary. Obsolete settings (`OBSOLETE_SETTINGS`, names only, built in the workflow) are a warning. There is one way to do each thing: no `AVAILABLE_DAYS` (the scan goes day by day up to `SCAN_DAYS` = 21 and stops at the first chosen day with no classes), no weekly mode, no `workflow_dispatch` inputs. A class name that isn't on at that time books nothing and sets `ReservationResult.problem` (summary: "Needs your attention"); names match with `looseText` (case, accents, spaces ignored).
