# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.0.0] - Unreleased

AutoWOD 4 needs your WODBuster login (`EMAIL`, `PASSWORD`), a 2Captcha API key (`TWO_CAPTCHA_API_KEY`) and your class times (`MONDAY`…`SUNDAY`). See *Upgrading from 3.x* in the README.

### ⚠️ Breaking changes
- `TWO_CAPTCHA_API_KEY` is required again. WODBuster's Cloudflare security check now blocks GitHub's computers unless the check is solved, so a missing key fails the run (red) with a message that says where to add it. 2Captcha is called only when that check is actually showing.

### Added
- AutoWOD solves WODBuster's Cloudflare security check with 2Captcha. A couple of dollars of 2Captcha credit lasts a long time at about $1.45 per 1,000 checks.

### Fixed
- If WODBuster refuses a booking with a message asking to try again (for example because the calendar was updated), AutoWOD reloads that day's classes and retries a few times, using the new class id if it changed. An "already booked" answer counts as booked.
- A later scheduled run can still book a chosen class that was left open after such a refusal, instead of waiting until the next day's opening. Runs stay idle when there is nothing left to book, and still wait to book on the opening second.
- A run that still has a booking problem ends red, so a missed class is visible. A class that has already started and comes back as `NoPuntuable` is treated as finished, not as a problem.
- Class ids from WODBuster are kept as sent. Some boxes now return an opaque token instead of a number; treating that token as a number produced `NaN`, and the booking or waiting-list request went out with `id=NaN`. AutoWOD no longer sends a request without a usable class id.
- The waiting-list handler can answer with the refreshed day and no `EsCorrecto` field. AutoWOD now checks the class state after that answer instead of treating it as a refusal with no reason. A refusal log includes the answer's keys and verdict fields, not athlete names.

## [3.0.0] - Unreleased

AutoWOD 3 needs only your login (`EMAIL`, `PASSWORD`) and your class times (`MONDAY`…`SUNDAY`). Every setting has one way to do it, and a setting AutoWOD can't use stops the run with a message that says what to fix. See *Upgrading from 2.x* in the README.

### ⚠️ Breaking changes
- `BOOKING_TIME` is gone. AutoWOD learns when your gym opens bookings from WODBuster's own countdown every time it's logged in (per weekday, Spain time) and keeps it in the Actions cache. The first run, or the first after 7 days without a booking run, doesn't know it yet: it books what's open, learns the time and, if it's within 5 hours, stays and books on the second.
- `AVAILABLE_DAYS` is gone. AutoWOD looks ahead by itself, day by day, until the first chosen day that isn't open yet (at most 21 days ahead).
- Weekly mode is gone: `BOOKING_FREQUENCY` and `BOOKING_WEEKDAY` are ignored. The daily runs already book a gym that opens the whole week at once.
- *Run workflow* has no fields any more (*Days to book ahead*, *Wait for BOOKING_TIME*, *booking time*). A manual run books whatever is open, right away.
- A day time AutoWOD can't read (`6pm`, `18,30`…) or having no day set at all now fails the run (red) with a message naming the variable and an example, instead of quietly booking nothing. `18:30`, `18.30`, `18h30`, `9:00` and `9` are all accepted.
- With a class name (`18:30|WOD`), a class that isn't on at that time is no longer swapped for the first class at that time: nothing is booked, and the summary lists the classes that are on at that time under *Needs your attention*. Names match ignoring case and accents.
- `booking-state.json` (in the Actions cache) has a new shape; 2.x files are still read.
- Forks that edited `daily-reservation.yml` don't get the new workflow through *Sync fork*: use *Discard commits* or fork again.

### Added
- Each run's summary starts with **Your settings**: the days, times and classes as AutoWOD understood them, and the secrets as set/missing (never their values). It also lists old settings that are still set (`AVAILABLE_DAYS`, `BOOKING_TIME`, `BOOKING_FREQUENCY`, `BOOKING_WEEKDAY`) so you can delete them; they don't fail the run.
- The results table shows the date of each day, marks days that aren't open yet as *🔒 Not open yet*, and lists anything you need to fix under *Needs your attention*.
- A second scheduled run queued behind the one that already booked tonight's opening stops without opening a browser.

### Changed
- Bookings go out on the second the day opens. The run logs in and gets past Cloudflare 5 minutes before `BOOKING_TIME`, syncs with WODBuster's own countdown, and books the moment the classes appear, starting with the day that just opened (it used to start Chrome and log in only at `BOOKING_TIME`, so the booking went out about 30 seconds late). Days already booked in an earlier run are skipped.
- No more relay of runs sleeping 5 hours each. The workflow wakes every two hours, and only the run that lands within 5 hours before `BOOKING_TIME` (or 10 minutes after) carries on; the rest stop in seconds. This also fixes runs that GitHub started between midnight and 04:30 booking at the wrong time.
- The login page no longer waits for every script on it to finish loading.

### Added
- AutoWOD remembers its browser between runs, so WODBuster stops emailing you about a new login every day. After logging in it keeps WODBuster's cookies (not Cloudflare's) in `wodbuster-session.enc`, encrypted with a key derived from your `PASSWORD` and `EMAIL`, and the workflow carries the file to the next run through the Actions cache. The next run restores them and skips the login if the session is still valid. Nothing to configure; if the file can't be read (e.g. you changed your password) AutoWOD just logs in as before.
- The schedule keeps itself switched on: each run re-enables the workflow through GitHub's API, so GitHub's 60-day inactivity rule doesn't switch it off in your fork.
- AutoWOD drives the Google Chrome that GitHub's Ubuntu machines already have, through `puppeteer-core`, instead of downloading Puppeteer's own Chrome (and a headless shell nobody used) on every run. It downloads Chrome stable only if none is installed. The *Install Chrome for Puppeteer* step is gone.

### Removed
- 2Captcha support: the `TWO_CAPTCHA_API_KEY` secret, the `@2captcha/captcha-solver` package and the login-page captcha interceptor. WODBuster dropped its login captcha in June 2026, and the interceptor would only have got in the way of Cloudflare's own check. If you set `TWO_CAPTCHA_API_KEY`, you can delete it.

### Fixed
- A run that waits for the opening now waits for the day that opens that night — the first day not open yet, which is the one WODBuster's countdown is for — even when that weekday isn't one you go to. Before, it skipped to the next chosen day, which opens on a later night: on 2026-12-15 (only Monday, Tuesday and Wednesday chosen) it waited for Monday 21 instead of Thursday 17, gave up 60 s after 22:30 and never used WODBuster's countdown.

## [2.2.0] - 2026-12-14

### Fixed
- Bookings work again. Since 27 November 2026 WODBuster's booking pages sit behind a Cloudflare check, and every run failed with no classes found. AutoWOD now runs an ordinary Chrome instead of one disguised as Chrome 91 on Windows: no faked User-Agent, no automation flag, and a real (virtual) window on GitHub's machines instead of headless mode. It waits for the check to clear and ticks the "verify you are human" box when one appears (#44).
- The 2Captcha helper no longer loads when no `TWO_CAPTCHA_API_KEY` is set. It took over Cloudflare's own check, which then could never clear (#44).
- `pnpm audit` passes again: `ws` (pulled in by Puppeteer) is pinned to a patched release (#44).

### Changed
- Bookings go through the same requests WODBuster's reservations page uses (`LoadClass.ashx`, `Calendario_Inscribir.ashx`, `Calendario_Avisar.ashx`) from the logged-in browser, instead of finding and clicking buttons. The old click-the-buttons flow stays as a fallback. Secrets and variables are unchanged: just sync your fork (#44).
- The workflows no longer restore a pnpm cache that was never saved (the path didn't match pnpm 11's store), or a Puppeteer cache that only re-copied the Chrome `pnpm install` had just downloaded. pnpm's real store is cached now.

### Docs
- The README no longer calls your fork a private copy: forks of a public repository are public, and so are their Actions logs (secrets stay masked). It also explains the Cloudflare check.

## [2.1.3] - 2026-11-23

### Fixed
- Logging in no longer fails about half the time. After the password, WODBuster sometimes asks whether to remember the device, and one of its answers can leave the page sitting on the question; every such run failed after a 30-second wait with "Login didn't go through". The bot now tries both answers, then opens the user area directly, and retries the whole login up to 3 times. When it still fails, the log shows what the login page says.
- Bookings are recognised again on GitHub's runners. WODBuster now picks its language from the browser, so the booking buttons came back in English and matched none of the expected states. The bot now asks for Spanish pages.
- The first day of a run is no longer always "No reservation slot found". WODBuster draws a day's classes after the page loads, and the bot read the page before they appeared. It now waits for the classes, or for the countdown shown before a day opens.
- Classes whose workout is already published can be booked. A "Wod" button that shows the workout sits before the booking button, and the bot was reading it as the booking state.

### Added
- The waiting-list cancel control is recognised as already being on the waiting list, so it counts as waitlisted instead of showing an empty message.
- "No reservation slot found" now lists the slots the page does show, and an unexpected button text is reported by name.

## [2.1.2] - 2026-11-18

### Fixed
- Bookings land on time again. GitHub was starting scheduled runs 6–7.5 hours late, past the 22:30 window, so runs booked nothing or booked after midnight. The workflow now fires at 09:27 and 12:27 UTC (off the hour, away from the :00 rush in GitHub's queue) and waits for `BOOKING_TIME` through a relay: since a job can't run past 6 hours, a run sleeps up to 5 hours and then starts a fresh run of itself, which carries on waiting. Needs no extra secrets or setup.
- Runs after midnight in Spain no longer start from yesterday's date. The first day to book, and the dates kept in the booking state, now follow the Madrid calendar instead of UTC.
- A login that didn't go through is no longer reported as `🔐 Logged in`. If WODBuster is still on its login page, the run now fails with "Login didn't go through" instead of a confusing `Invalid time value` further on.

## [2.1.1] - 2026-11-17

### Fixed
- Logging in works again. Since 11 November 2026 every run failed right after `Logging in...` with `Navigation timeout of 60000 ms exceeded`, because WODBuster now updates the login page in place instead of reloading it. The bot now waits for whichever happens first: a page load, a redirect, or the login form being replaced. A rejected login now fails with an explicit "Login didn't go through" message instead of a generic timeout. Thanks to @dquintanaco1994 for the fix.

### Security
- Upgraded `puppeteer` to 25.16.0 and `vite` to ^8.1.6, and pinned patched `brace-expansion`, `nanoid` and `source-map-js`, clearing the critical and high advisories reported by `pnpm audit`.

## [2.1.0] - 2026-09-22

### Fixed
- Bookings are now sent at the configured local time instead of whenever GitHub's scheduler got around to it. Scheduled runs had been starting 113-177 minutes after their `cron` time, which pushed a 22:30 booking past midnight. The workflow now fires hours early, installs and warms everything while it waits, then sleeps until the exact booking moment (Europe/Madrid, DST included).

### Added
- `BOOKING_TIME` repository variable (default `22:30`) to choose when the booking is sent.

### Changed
- The two `cron` entries no longer exist to cover summer and winter time — the booking moment is resolved in `Europe/Madrid` at run time, so daylight saving needs no schedule changes. They now sit at 15:30 and 17:30 UTC as redundancy against GitHub dropping a scheduled run, each with enough margin to absorb the queue delay on its own.
- Manual runs no longer wait for `BOOKING_TIME`, and no longer queue behind a scheduled run that is waiting for its window.
- The run summary flags a run that started too late to hit the booking window, with a 15-minute grace so the backup run doesn't trip it nightly.

### Security
- Overrode `js-yaml` to `^4.3.2`, clearing two high-severity advisories reachable through `puppeteer > cosmiconfig`. The override lives in `pnpm-workspace.yaml`, which is where pnpm 11 reads it from.

## [2.0.1] - 2026-07-28

### Changed
- Removed the 2Captcha account and API key from setup requirements while WODBuster no longer presents a login CAPTCHA. The fallback remains available if the check returns.
- Added instructions for updating a fork to the latest AutoWOD version.

### Security
- Updated vulnerable transitive dependencies to patched releases.

## [2.0.0] - 2026-07-04

First tagged release.

### Added
- Weekly booking schedule mode (`BOOKING_FREQUENCY=weekly` with `BOOKING_WEEKDAY`) for gyms that open the whole week at once.
- Class-name disambiguation for gyms that run multiple classes at the same start time (`MONDAY=18:00|CrossFit`).
- Booking-state early-exit: runs skip login and the CAPTCHA entirely when every upcoming bookable day is already in a terminal state.

### Fixed
- Stop the booking loop at the gym's reservation horizon instead of re-processing — and re-booking — the last reachable day (#34).
- Tolerate the login page no longer serving a Cloudflare Turnstile; proceed straight to login when no widget renders (#33).
- Scope Vitest to `src` so compiled `dist` tests are ignored (#32).

### Security
- Address high and critical dependency CVEs (#31).

[2.0.1]: https://github.com/RubenGlez/autowod/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/RubenGlez/autowod/releases/tag/v2.0.0
