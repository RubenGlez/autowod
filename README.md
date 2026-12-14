# AutoWOD

[![Daily Reservation](https://github.com/RubenGlez/autowod/actions/workflows/daily-reservation.yml/badge.svg)](https://github.com/RubenGlez/autowod/actions/workflows/daily-reservation.yml)
[![CI](https://github.com/RubenGlez/autowod/actions/workflows/ci.yml/badge.svg)](https://github.com/RubenGlez/autowod/actions/workflows/ci.yml)

Automatically books your workout sessions on [WODBuster](https://wodbuster.com/) — the booking platform used by many CrossFit gyms. Once set up, it runs every day in the cloud so you never have to worry about grabbing a spot.

> **Is your gym on WODBuster?** Check your gym's booking page URL. If it contains `wodbuster.com`, you're good to go.

---

## What you need before starting

- A GitHub account (free) — [sign up here](https://github.com/join) if you don't have one
- Your WODBuster login email and password

---

## Setup (one time only)

### 1. Fork this repository

Click the **Fork** button at the top right of this page. This creates your own copy of the tool under your GitHub account.

> **Your fork is public.** GitHub doesn't allow private forks of a public repository, so anyone can see your copy and its **Actions** run logs (which days and class times were booked). Your `EMAIL`, `PASSWORD` and any other secrets are never shown: GitHub masks them in every log, and AutoWOD masks your email on the pages it describes.

### 2. Add your secrets

Secrets are for sensitive information like your password. GitHub keeps them encrypted and never shows them in logs.

1. In your forked repository, click **Settings**
2. In the left sidebar, click **Secrets and variables → Actions**
3. Make sure you're on the **Secrets** tab
4. Click **New repository secret** and add each of the following:

| Name | Value |
|------|-------|
| `EMAIL` | Your WODBuster login email |
| `PASSWORD` | Your WODBuster password |

### 3. Set your weekly schedule

Your schedule uses **repository variables** — unlike secrets, you can see and edit them at any time without deleting and recreating them. These are NOT environment variables on your computer; they live on GitHub, in your repository settings.

1. Still in **Settings → Secrets and variables → Actions**
2. Click the **Variables** tab (not the Secrets tab)
3. Click **New repository variable** and add a variable for each day you want to book

| Name | Value example | Meaning |
|------|--------------|---------|
| `MONDAY` | `18:00` | Book the 6 PM class every Monday |
| `TUESDAY` | `18:00` | Book the 6 PM class every Tuesday |
| `WEDNESDAY` | `09:00` | Book the 9 AM class every Wednesday |
| `THURSDAY` | `18:00` | |
| `FRIDAY` | `18:00` | |
| `SATURDAY` | `10:00` | |
| `SUNDAY` | `10:00` | |

- Use 24-hour format (`18:00` not `6:00 PM`)
- Only add variables for days you actually want to book — skip the rest

**Two classes at the same time?** If your gym offers multiple classes at the same start time (e.g. CrossFit and Endurance both at 18:00), add the class name after a `|`:

```
MONDAY=18:00|CrossFit
TUESDAY=18:00|Endurance
```

**Optional — how many days ahead to book:**

| Name | Value | Meaning |
|------|-------|---------|
| `AVAILABLE_DAYS` | `7` | Book up to 7 days in advance (default if not set) |
| `BOOKING_FREQUENCY` | `daily` | Use `daily` to try every day, or `weekly` to book only once per week |
| `BOOKING_WEEKDAY` | `sunday` | Used with `BOOKING_FREQUENCY=weekly`; choose `monday` through `sunday` |
| `BOOKING_TIME` | `22:30` | Time of day (Spain time, 24h `HH:MM`) when the booking is sent |

### 4. Enable GitHub Actions

1. Click the **Actions** tab in your forked repository
2. If prompted, click **I understand my workflows, go ahead and enable them**

That's it! By default, the tool will now run automatically every evening at 22:30 Spain time (summer and winter alike — you don't have to touch anything when the clocks change).

---

## Checking if it worked

1. Click the **Actions** tab in your repository
2. Click the latest **AutoWOD** run
3. You'll see a summary card showing exactly what happened for each day — no need to read through logs

A green checkmark means the run completed. Check the summary card to see which sessions were booked.

---

## Changing your schedule

Go to **Settings → Secrets and variables → Actions → Variables tab**, click the repository variable you want to change (e.g. `MONDAY`), update the value, and save. The next run will pick it up automatically.

### Changing the time bookings are sent

Set the `BOOKING_TIME` variable to any `HH:MM` in Spain time — `22:30` if you leave it unset. Daylight saving is handled for you.

The workflow wakes up many hours early on purpose. GitHub's scheduler is a queue, not an alarm clock: a `cron` entry can start 6–7 hours after the time you asked for (and that delay keeps growing), and sometimes doesn't fire at all. So AutoWOD starts in the morning and waits until `BOOKING_TIME` to book on the dot.

A single GitHub Actions job can't run longer than 6 hours, so the wait is a relay: a run that starts too early sleeps for up to 5 hours, then starts a fresh run of the same workflow ("Relay to a fresh run" in the log), which carries on waiting. Those hand-overs start within seconds — only scheduled runs sit in GitHub's queue. Expect two or three *Daily Reservation* runs per day in the Actions tab, each "in progress" for hours; that's the wait, not a hang. The last one installs everything and books. No extra setup is needed: the workflow uses its own built-in token.

The `cron` lines in `.github/workflows/daily-reservation.yml` (in UTC) fire at 09:27 and 12:27 — off the hour on purpose, since GitHub's queue is busiest at :00. That covers any `BOOKING_TIME` from early afternoon to midnight; if you book much earlier in the day, move them earlier too. The run summary warns you when a run started too late to hit the window.

---

## Updating to the latest version

AutoWOD improves over time. Because you're running your own fork, updates don't reach you automatically — you pull them in with one click.

1. Go to your forked repository's main page
2. If your fork is behind, GitHub shows a **This branch is X commits behind** notice near the top
3. Click **Sync fork**, then **Update branch**

Your secrets and schedule variables are stored separately in your repository settings, so syncing never touches them. The next scheduled run uses the updated code.

---

## My gym opens all reservations on one day

Some gyms release the full week's schedule at once (e.g. every Sunday). In that case, set these repository variables:

| Name | Value example |
|------|---------------|
| `BOOKING_FREQUENCY` | `weekly` |
| `BOOKING_WEEKDAY` | `sunday` |
| `AVAILABLE_DAYS` | `7` |

The workflow still wakes up every day because GitHub Actions schedules cannot be changed by repository variables, but AutoWOD will skip immediately on the other days — before waiting for the booking window, installing dependencies or launching the browser.

You can also trigger the tool manually whenever you need:

1. Go to **Actions → Daily Reservation**
2. Click **Run workflow** (top right)
3. In the *Days to book ahead* field, enter the number of days you want to cover (e.g. `7`)
4. Click **Run workflow**

Manual runs always run immediately (leave *Wait for BOOKING_TIME* unticked; the relay uses it) — they don't wait for `BOOKING_TIME`, and they don't queue behind a scheduled run that is still waiting for its window, even when `BOOKING_FREQUENCY=weekly`.

---

## Troubleshooting

**WODBuster shows a Cloudflare "Un momento… Verificación de seguridad en curso" check**
- That's expected: since November 2026 WODBuster's booking pages sit behind Cloudflare. AutoWOD runs a normal Chrome (with a virtual screen on GitHub's machines), waits for the check to clear, ticks the "verify you are human" box if one appears, and then books through WODBuster's own booking requests. You don't need to do anything
- If a run log says `Cloudflare security check did not clear`, sync your fork (see *Updating to the latest version*) and open an issue if it keeps happening

**The run shows a red ✗**
- Open the run and check the summary card or the step logs for the error message
- Most common cause: a secret is missing or has a typo — double-check `EMAIL` and `PASSWORD`

**All days show "Skipped" in the summary**
- You haven't added any repository variables yet — go to **Settings → Secrets and variables → Actions → Variables tab** and add at least one (e.g. name: `MONDAY`, value: `18:00`)

**"Could not find Chrome" error**
- Make sure your fork is up to date with the latest version of this repository
- Do not remove or modify the *Install Chrome for Puppeteer* step in the workflow file

**Wrong class booked when multiple classes share a time**
- Add the class name to your variable: `MONDAY=18:00|CrossFit`
- The name match is not case-sensitive

**WODBuster starts showing a CAPTCHA again**
- WODBuster does not currently show a CAPTCHA on login, so AutoWOD needs no CAPTCHA service or API key
- AutoWOD keeps its 2Captcha fallback in case the check returns. If that happens, create a 2Captcha account, add credit, and save its API key as the `TWO_CAPTCHA_API_KEY` repository secret

---

## Privacy & cost

- Your email and password are stored as encrypted GitHub secrets — only your workflow can read them
- GitHub Actions is free for public repositories
- AutoWOD currently requires no paid service

---

## Disclaimer

This tool is designed for WODBuster-powered gyms. Please make sure you have permission from your gym to automate bookings, and use it responsibly in line with their booking policies.

## License

ISC — see the [LICENSE](LICENSE) file for details.
