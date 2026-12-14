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

That's it! By default, the tool now books automatically every evening at 22:30 Spain time, on the second (summer and winter alike — you don't have to touch anything when the clocks change).

---

## Checking if it worked

1. Click the **Actions** tab in your repository
2. Click the latest **AutoWOD** run that has a *Book Workout Session* job (most runs only check the clock and stop; see *Changing the time bookings are sent*)
3. You'll see a summary card showing exactly what happened for each day — no need to read through logs

A green checkmark means the run completed. Check the summary card to see which sessions were booked.

---

## Changing your schedule

Go to **Settings → Secrets and variables → Actions → Variables tab**, click the repository variable you want to change (e.g. `MONDAY`), update the value, and save. The next run will pick it up automatically.

### Changing the time bookings are sent

Set the `BOOKING_TIME` variable to the time your gym opens bookings, as `HH:MM` in Spain time — `22:30` if you leave it unset. Daylight saving is handled for you.

GitHub's scheduler is a queue, not an alarm clock: a scheduled run can start many hours after the time it was set for (15 hours or more in December 2026, and growing), and sometimes doesn't start at all. So AutoWOD doesn't rely on one alarm. The workflow wakes up **every two hours**, and each run first checks the clock:

- If `BOOKING_TIME` is more than 5 hours away (or passed more than 10 minutes ago), the run stops after a few seconds. You'll see these short runs in the Actions tab, with only the *Decide whether to book now* job; that's normal.
- The run that lands within 5 hours before `BOOKING_TIME` waits. Five minutes before the time, it logs in and gets past WODBuster's Cloudflare check. Then it waits for the second the day opens, using WODBuster's own countdown, and books straight away, starting with the day that just opened. Whatever GitHub's delay, a run every two hours lands in that 5-hour window, as long as GitHub does start the runs: if GitHub skips or drops one of them, another one still lands in the window, but if it skips two in a row, that evening's booking can be missed.

Only one booking run waits at a time. If a second one lands in the same window, it waits its turn and then finds your sessions already booked (or tries again if the first one failed).

Nothing to set up: no tokens, no extra accounts.

### Keeping the schedule switched on

GitHub switches off scheduled workflows in public repositories after 60 days without any activity, and a fork that just runs AutoWOD has none. To prevent that, every run re-enables its own workflow through GitHub's API (the *Keep the schedule alive* step), which counts as activity. You don't need to do anything. If your schedule was switched off before you updated, go to **Actions → Daily Reservation** and click **Enable workflow** once.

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

The workflow still wakes up every day because GitHub Actions schedules cannot be changed by repository variables, but AutoWOD stops after a few seconds on the other days, before installing anything or opening the browser.

You can also trigger the tool manually whenever you need:

1. Go to **Actions → Daily Reservation**
2. Click **Run workflow** (top right)
3. In the *Days to book ahead* field, enter the number of days you want to cover (e.g. `7`)
4. Click **Run workflow**

Manual runs book right away, even when `BOOKING_FREQUENCY=weekly`, and they never queue behind a scheduled run that is waiting for its window. Tick *Wait for BOOKING_TIME* only if you want a manual run to behave like the scheduled one: log in shortly before `BOOKING_TIME` and book on the second. That only works when `BOOKING_TIME` is less than 5 hours away.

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
- AutoWOD uses the Google Chrome that GitHub's Ubuntu machines come with, and downloads one only if it is missing. Don't change `runs-on: ubuntu-latest` in the workflow file

**Wrong class booked when multiple classes share a time**
- Add the class name to your variable: `MONDAY=18:00|CrossFit`
- The name match is not case-sensitive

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
