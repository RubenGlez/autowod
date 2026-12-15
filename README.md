# AutoWOD

[![Daily Reservation](https://github.com/RubenGlez/autowod/actions/workflows/daily-reservation.yml/badge.svg)](https://github.com/RubenGlez/autowod/actions/workflows/daily-reservation.yml)
[![CI](https://github.com/RubenGlez/autowod/actions/workflows/ci.yml/badge.svg)](https://github.com/RubenGlez/autowod/actions/workflows/ci.yml)

AutoWOD books your classes at your gym on [WODBuster](https://wodbuster.com/) for you, automatically, every day, at the exact moment booking opens. You set it up once on GitHub (free) and then forget about it.

> **Is your gym on WODBuster?** Look at your gym's booking page address. If it contains `wodbuster.com`, AutoWOD works for you.

---

## What you need

- A free GitHub account — [sign up here](https://github.com/join) if you don't have one
- Your WODBuster login email and password
- The class time you want for each day of the week

## Setup (about 5 minutes, one time only)

### 1. Make your own copy (fork)

Click the **Fork** button at the top right of this page, then **Create fork**. This creates your own copy of AutoWOD in your GitHub account.

> **Your copy is public.** GitHub doesn't allow private copies (forks) of a public repository, so anyone can see your copy and its **Actions** run logs (which days and class times were booked). Your email and password are never shown there: GitHub hides secrets in every log.

### 2. Turn on Actions in your copy

In your copy, open the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**.

### 3. Add your WODBuster login (secrets)

1. In your copy, open **Settings → Secrets and variables → Actions**
2. On the **Secrets** tab, click **New repository secret**
3. Add these two secrets, one at a time:

| Name (type it exactly like this) | Value |
|------|-------|
| `EMAIL` | Your WODBuster login email |
| `PASSWORD` | Your WODBuster password |

Secrets are stored encrypted. Nobody can read them back, not even you.

### 4. Add your class times (variables)

1. Still in **Settings → Secrets and variables → Actions**, open the **Variables** tab
2. Click **New repository variable**
3. Add one variable for each day you want to book:

| Name | Value example | Meaning |
|------|---------------|---------|
| `MONDAY` | `18:00` | Book the 18:00 class every Monday |
| `TUESDAY` | `18:00` | Book the 18:00 class every Tuesday |
| `WEDNESDAY` | `19:30` | Book the 19:30 class every Wednesday |
| `THURSDAY` | `18:00` | |
| `FRIDAY` | `18:00` | |
| `SATURDAY` | `10:00` | |
| `SUNDAY` | `10:00` | |

- Write the time in 24-hour format: `18:00`, not `6:00 PM`
- Skip the days you don't want to book
- **Two classes at the same time?** Add the class name after a `|`, for example `18:00|CrossFit`

**Optional variables** (you don't need them unless they apply to you):

| Name | Default if not set | What it does |
|------|--------------------|--------------|
| `AVAILABLE_DAYS` | `7` | How many days ahead AutoWOD looks for classes to book |
| `BOOKING_TIME` | `22:30` | The time your gym opens bookings, Spain time, as `HH:MM` |
| `BOOKING_FREQUENCY` | `daily` | `weekly` if your gym opens the whole week at once (see [below](#my-gym-opens-the-whole-week-on-one-day)) |
| `BOOKING_WEEKDAY` | `sunday` | The day your gym opens the week, only used with `BOOKING_FREQUENCY` = `weekly` |

### 5. Done! Check that it works

From now on AutoWOD books by itself every evening when your gym opens bookings (22:30 Spain time unless you changed `BOOKING_TIME`).

If you want to check your setup today instead of waiting for tonight:

1. Go to **Actions → Daily Reservation**
2. Click **Run workflow** on the right and then **Run workflow** again, leaving the fields as they are
3. Wait a minute or two and look at the result (see the next section)

A manual run books straight away, so it can only book classes that are already open. That's fine for a test: if the summary shows your days as booked, already booked, on the waiting list, or "slot not found" because the day isn't open yet, your login and settings are working.

---

## How to know it worked

1. Open the **Actions** tab in your copy
2. You'll see many short runs of **AutoWOD**. That's normal: most of them just check the time and stop
3. Open the latest run that has a **Book Workout Session** job
4. Look at the **AutoWOD Booking Results** table at the bottom of the run page. It shows, for each day, the time and what happened:

| Status | Meaning |
|--------|---------|
| ✅ Booked | You have the class |
| ⏳ Waitlisted | The class was full, you're on the waiting list |
| ℹ️ Already booked | You already had that class |
| ℹ️ Already waitlisted | You were already on that class's waiting list |
| ⚠️ Booked at a different time | You already have a class that day, but at another time |
| ❌ Class already finished | That class has already taken place |
| 🔍 Slot not found | No class at that time was found (the day may not be open yet, or the time is wrong) |
| ⏭️ Skipped | You didn't set a time for that day |

You can also check your bookings directly on WODBuster.

---

## Changing your classes or times

Go to **Settings → Secrets and variables → Actions → Variables**, click the day you want to change (for example `MONDAY`), change the value and click **Update variable**. To stop booking a day, delete its variable. To add a day, create its variable. The next run uses the new values.

If your gym opens bookings at a different time, set `BOOKING_TIME` (for example `21:00`). You never have to change anything for summer or winter time.

---

## Keeping your copy up to date

AutoWOD is improved from time to time, but your copy doesn't update by itself:

1. Go to the main page of your copy
2. If it's behind, GitHub shows **This branch is X commits behind** near the top
3. Click **Sync fork**, then **Update branch**

Your login and class times are stored in your settings, so syncing never touches them.

---

## Stopping or pausing AutoWOD

- **Pause it:** go to **Actions → Daily Reservation**, click the **⋯** menu and choose **Disable workflow**. To start again, choose **Enable workflow** in the same place
- **Stop booking one day:** delete that day's variable (for example `SATURDAY`)

If you pause it while a run is already in progress, that run may switch it back on. If that happens, disable it again once the run has finished.

---

## My gym opens the whole week on one day

Some gyms open the full week's schedule at once, for example every Sunday. If yours does, add these variables:

| Name | Value example |
|------|---------------|
| `BOOKING_FREQUENCY` | `weekly` |
| `BOOKING_WEEKDAY` | `sunday` |
| `AVAILABLE_DAYS` | `7` |

AutoWOD will then only book on that day of the week.

You can also book the week by hand whenever you want, from **Actions → Daily Reservation → Run workflow**. In **Days to book ahead** you can type how many days to cover (for example `7`).

---

## Questions and problems

**No booking happened last night**
- Open the latest run with a **Book Workout Session** job in the **Actions** tab and read the results table
- If the run has a red ✗, the most common cause is a wrong `EMAIL` or `PASSWORD`. Delete the secret and add it again carefully
- If all days say **Skipped**, you haven't added any day variables yet (step 4)
- If a day says **Slot not found**, check that the time is written exactly as the gym shows it, and add the class name if several classes start at the same time (`18:00|CrossFit`)
- Make sure your copy is up to date (see *Keeping your copy up to date*)

**I see lots of short runs every day. Is something wrong?**
- No. AutoWOD checks in every couple of hours, and most of those runs stop after a few seconds. Only the run that arrives in the hours before the booking time goes on to book

**The runs start late. Is that a problem?**
- No. GitHub often starts scheduled runs hours late, and that's expected. AutoWOD doesn't depend on GitHub being on time: a run arrives in the hours before booking opens, waits, and books at the exact second. If GitHub skips one check, another one covers it; only if GitHub skipped two checks in a row could an evening be missed, which is rare

**GitHub disabled my workflow**
- GitHub switches off scheduled workflows in copies that have had no activity for 60 days. AutoWOD now keeps itself switched on, so you don't need to do anything
- If it was switched off before you updated, go to **Actions → Daily Reservation** and click **Enable workflow** once, then sync your copy

**There's a `TWO_CAPTCHA_API_KEY` secret in my copy**
- It's no longer used. You can delete it

**A run mentions a Cloudflare security check ("Un momento… Verificación de seguridad en curso")**
- That's normal: WODBuster shows this check and AutoWOD gets past it by itself. If a run fails with `Cloudflare security check did not clear`, sync your copy and [open an issue](https://github.com/RubenGlez/autowod/issues) if it keeps happening

**"Could not find Chrome" error**
- Sync your copy with the latest version. Don't change the workflow file

**Does WODBuster email me about a new login every day?**
- It shouldn't. AutoWOD remembers its browser between runs, so WODBuster recognises it instead of emailing you about a "nuevo inicio de sesión" every day. There's nothing to configure. You may still get the email now and then, for example the first time after an update or after you change your password
- What it remembers is locked with your password, so nobody else can use it

**The wrong class was booked when several classes start at the same time**
- Add the class name: `MONDAY=18:00|CrossFit`. Capital letters don't matter

---

## How it works

AutoWOD runs for free on GitHub's computers. It checks in every couple of hours; when booking is about to open, it logs in to WODBuster a few minutes early and books your classes the second the new day opens. It also keeps itself switched on so GitHub doesn't turn it off. You don't need to install anything or create any other accounts.

Developers: see [AGENTS.md](AGENTS.md) for technical details and [CHANGELOG.md](CHANGELOG.md) for what changed in each version.

---

## Privacy & cost

- Your email and password are stored as encrypted GitHub secrets, and only your workflow can use them
- GitHub Actions is free for public repositories
- AutoWOD doesn't need any paid service

## Disclaimer

This tool is designed for gyms that use WODBuster. Please make sure your gym allows automated bookings, and use it responsibly in line with their booking policies.

## License

ISC — see the [LICENSE](LICENSE) file for details.
