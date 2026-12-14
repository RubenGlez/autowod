All `waitForNetworkIdle` calls use `{ timeout: 5000 }.catch(() => {})` — WODBuster keeps long-polling connections open that prevent the network from going fully idle.

WODBuster removed the Cloudflare Turnstile from the login page (June 2026). With a `TWO_CAPTCHA_API_KEY` set, the captcha flow waits ~15s for a widget to render; if none appears it proceeds straight to login. It only solves, and retries up to 3 times, when a widget is actually present. Without a key it skips detection entirely and never injects `captcha-interceptor.js` (that script hijacks `window.turnstile`, which would stop Cloudflare's own challenge from clearing).

Since Nov 2026 Cloudflare challenges `/athlete/*` (reservas.aspx and the `/athlete/handlers/*.ashx` JSON endpoints answer 403 `cf-mitigated: challenge`). Bookings go through the handlers (`src/services/api.ts`: `LoadClass.ashx`, `Calendario_Inscribir.ashx`, `Calendario_Avisar.ashx`) via `fetch` inside the logged-in page. When a handler is challenged, the bot opens reservas.aspx, lets the check clear (`src/services/cloudflare.ts` waits up to 60s and clicks the Turnstile box), then retries with the `cf_clearance` cookie. Chrome runs with a real window under Xvfb in CI (`src/services/display.ts`), with no faked User-Agent and no `--enable-automation` flag. The old click-the-buttons flow is the fallback.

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
