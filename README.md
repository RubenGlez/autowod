# AutoWOD

[![Daily Reservation](https://github.com/RubenGlez/autowod/actions/workflows/daily-reservation.yml/badge.svg)](https://github.com/RubenGlez/autowod/actions/workflows/daily-reservation.yml)
[![CI](https://github.com/RubenGlez/autowod/actions/workflows/ci.yml/badge.svg)](https://github.com/RubenGlez/autowod/actions/workflows/ci.yml)

AutoWOD books your classes at your gym on [WODBuster](https://wodbuster.com/) for you, automatically, every day, at the exact moment booking opens. You set it up once on GitHub (free) and then forget about it.

> **Is your gym on WODBuster?** Look at your gym's booking page address. If it contains `wodbuster.com`, AutoWOD works for you.

---

## What you need

- A free GitHub account — [sign up here](https://github.com/join) if you don't have one
- Your WODBuster login email and password
- A 2Captcha account with a small balance (see below) — this lets AutoWOD get past WODBuster's "are you a person?" check
- The class time you want for each day of the week

## Setup (about 10 minutes, one time only)

### 1. Make your own copy (fork)

Click the **Fork** button at the top right of this page, then **Create fork**. This creates your own copy of AutoWOD in your GitHub account.

> **Your copy is public.** GitHub doesn't allow private copies (forks) of a public repository, so anyone can see your copy and its **Actions** run logs (which days and class times were booked). Your email, password and 2Captcha key are never shown there: GitHub hides secrets in every log.

### 2. Turn on Actions in your copy

In your copy, open the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**.

### 3. Create a 2Captcha account

WODBuster shows a short security check before the booking pages. AutoWOD uses [2Captcha](https://2captcha.com/) to get past that check.

1. Go to [https://2captcha.com/](https://2captcha.com/) and create an account
2. Add a small balance — a couple of dollars is enough. Each check costs a fraction of a cent (about $1.45 per 1,000 checks), so that credit lasts months or even years
3. Open your 2Captcha dashboard and copy your **API key**

You only pay when AutoWOD actually meets the security check. If a page opens without it, 2Captcha is not used and nothing is charged.

### 4. Add your secrets

1. In your copy, open **Settings → Secrets and variables → Actions**
2. On the **Secrets** tab, click **New repository secret**
3. Add these three secrets, one at a time:

| Name (type it exactly like this) | Value |
|------|-------|
| `EMAIL` | Your WODBuster login email |
| `PASSWORD` | Your WODBuster password |
| `TWO_CAPTCHA_API_KEY` | Your 2Captcha API key |

Secrets are stored encrypted. Nobody can read them back, not even you.

### 5. Add your class times (variables)

1. Still in **Settings → Secrets and variables → Actions**, open the **Variables** tab
2. Click **New repository variable**
3. Add one variable for each day you want to book:

| Name | Value example | Meaning |
|------|---------------|---------|
| `MONDAY` | `18:00` | Book the 18:00 class every Monday |
| `TUESDAY` | `18:00` | Book the 18:00 class every Tuesday |
| `WEDNESDAY` | `19:30` | Book the 19:30 class every Wednesday |
| `THURSDAY` … `SUNDAY` | | Same idea |

- Use the 24-hour clock: `18:00` (`18.00`, `18h00` or just `18` work too), not `6:00 PM`
- Skip the days you don't want to book
- **Two classes at the same time?** Add the class name after a `|`, for example `18:00|CrossFit`. If that class isn't on that day, AutoWOD books nothing and tells you

That's all. You don't tell AutoWOD when your gym opens bookings: it reads it from WODBuster by itself.

### 6. Done! Check that it works

From now on AutoWOD books by itself, on the second your gym opens bookings.

If you want to check your setup today instead of waiting for tonight:

1. Go to **Actions → Daily Reservation**
2. Click **Run workflow** on the right and then the green **Run workflow** button
3. Wait a minute or two and look at the result (see the next section)

A manual run books straight away, so it can only book classes that are already open. That's fine for a test: the run page shows **Your settings** as AutoWOD understood them, and if your days show as booked, already booked, on the waiting list or "not open yet", everything works. If a setting is wrong, the run turns red and says exactly what to fix.

---

## How to know it worked

1. Open the **Actions** tab in your copy
2. You'll see many short runs of **AutoWOD**. That's normal: most of them just check the time and stop
3. Open the latest run that has a **Book Workout Session** job
4. At the bottom of the run page you'll see **Your settings** and the **AutoWOD booking results**. Anything you need to fix is listed under **Needs your attention**. The results show, for each day, what happened:

| Status | Meaning |
|--------|---------|
| ✅ Booked | You have the class |
| ⏳ Waitlisted | The class was full, you're on the waiting list |
| ℹ️ Already booked | You already had that class |
| ℹ️ Already waitlisted | You were already on that class's waiting list |
| ⚠️ Booked at a different time | You already have a class that day, but at another time |
| ❌ Class already finished | That class has already taken place |
| 🔒 Not open yet | Booking for that day hasn't opened yet; a later run will book it |
| ⚠️ Not booked — see below | No class at that time, no class with that name, or WODBuster refused the booking: the reason is under **Needs your attention** |

If WODBuster says the calendar was updated and asks to try again, AutoWOD reloads that day and tries a few more times. If the class is still not booked, the run turns red so you can see it, and a later check-in tries again. You do not need to start a manual run.

You can also check your bookings directly on WODBuster.

---

## Changing your classes or times

Go to **Settings → Secrets and variables → Actions → Variables**, click the day you want to change (for example `MONDAY`), change the value and click **Update variable**. To stop booking a day, delete its variable. To add a day, create its variable. The next run uses the new values.

You never have to change anything for summer or winter time.

---

## Keeping your copy up to date

AutoWOD is improved from time to time, but your copy doesn't update by itself:

1. Go to the main page of your copy
2. If it's behind, GitHub shows **This branch is X commits behind** near the top
3. Click **Sync fork**, then **Update branch**

Your login and class times are stored in your settings, so syncing never touches them.

---

## Upgrading from 3.x

AutoWOD 4 needs one extra secret: your 2Captcha API key.

- **Sync your copy** as above
- **Create a 2Captcha account** and add the `TWO_CAPTCHA_API_KEY` secret (see *Create a 2Captcha account* and *Add your secrets* above). If you still have an old `TWO_CAPTCHA_API_KEY` from AutoWOD 2, you can keep it — just make sure the 2Captcha account still has some credit
- If the key is missing, the next booking run turns red and **Your settings** tells you to add it

## Upgrading from 2.x

AutoWOD 3 finds out when your gym opens bookings and how far ahead, by itself. AutoWOD 4 also needs a 2Captcha API key (see *Upgrading from 3.x*).

- **Sync your copy** as above
- **Add `TWO_CAPTCHA_API_KEY`** if it isn't already set
- **Delete the old settings** `AVAILABLE_DAYS`, `BOOKING_TIME`, `BOOKING_FREQUENCY` and `BOOKING_WEEKDAY` if you have them. They're ignored, and each run's summary reminds you while they're still there
- **Gyms that open the whole week at once** need nothing special any more
- **Did you ever edit the workflow file** (`.github/workflows/daily-reservation.yml`), for example to change the schedule? Then **Sync fork** can't update it and you keep the old schedule. Click **Sync fork** and choose **Discard commits** (this throws away your own edits and makes your copy identical to AutoWOD; your secrets and variables stay), or delete your copy and fork it again (then add your secrets and variables again)

---

## Stopping or pausing AutoWOD

- **Pause it:** go to **Actions → Daily Reservation**, click the **⋯** menu and choose **Disable workflow**. To start again, choose **Enable workflow** in the same place
- **Stop booking one day:** delete that day's variable (for example `SATURDAY`)

If you pause it while a run is already in progress, that run may switch it back on. If that happens, disable it again once the run has finished.

---

## Questions and problems

**No booking happened last night**
- Open the latest run with a **Book Workout Session** job in the **Actions** tab and read the results table
- If the run has a red ✗, the most common cause is a wrong `EMAIL` or `PASSWORD`, or a missing `TWO_CAPTCHA_API_KEY`. Delete the secret and add it again carefully
- If a setting is wrong, the run is red and **Your settings** says what to fix
- If 2Captcha runs out of credit, add a little more on [2captcha.com](https://2captcha.com/)
- If a day is under **Needs your attention**, check the time (and class name) against your gym's timetable
- If WODBuster asked to try again and the class is still not booked, wait for the next check-in: AutoWOD will try that open day again. The failed run is red on purpose
- Make sure your copy is up to date (see *Keeping your copy up to date*)

**I see lots of short runs every day. Is something wrong?**
- No. AutoWOD checks in every couple of hours, and most of those runs stop after a few seconds. Only the run that arrives in the hours before the booking time goes on to book. If a class was left unbooked because WODBuster asked to try again, the next check-in books that open day, then later runs go back to stopping quickly

**The runs start late. Is that a problem?**
- No. GitHub often starts scheduled runs hours late, and that's expected. AutoWOD doesn't depend on GitHub being on time: a run arrives in the hours before booking opens, waits, and books at the exact second. If GitHub skips one check, another one covers it; only if GitHub skipped two checks in a row could an evening be missed, which is rare

**GitHub disabled my workflow**
- GitHub switches off scheduled workflows in copies that have had no activity for 60 days. AutoWOD now keeps itself switched on, so you don't need to do anything
- If it was switched off before you updated, go to **Actions → Daily Reservation** and click **Enable workflow** once, then sync your copy

**A run mentions a Cloudflare security check**
- That's normal: WODBuster shows this check and AutoWOD gets past it with 2Captcha. If a run fails with `Cloudflare security check did not clear`, check that `TWO_CAPTCHA_API_KEY` is set and that your 2Captcha account still has credit. Sync your copy and [open an issue](https://github.com/RubenGlez/autowod/issues) if it keeps happening

**"Could not find Chrome" error**
- Sync your copy with the latest version. Don't change the workflow file

**Does WODBuster email me about a new login every day?**
- It shouldn't. AutoWOD remembers its browser between runs, so WODBuster recognises it instead of emailing you about a new login every day. There's nothing to configure. You may still get the email now and then, for example the first time after an update or after you change your password
- What it remembers is locked with your password, so nobody else can use it

**My gym opens the whole week at once, or not at 22:30**
- Nothing to do: AutoWOD reads when your gym opens bookings from WODBuster's own countdown, and books every day that is open, however far ahead. The run summary shows the opening time it found ("Your gym opens bookings at …")
- The very first run after you set it up (or after a week with no bookings) doesn't know the time yet: it books what's open, reads the time, and waits for it if it's within a few hours

**The wrong class was booked when several classes start at the same time**
- Add the class name: `MONDAY` = `18:00|CrossFit`. Capital letters and accents don't matter

---

## How it works

AutoWOD runs on GitHub's computers. It checks in every couple of hours; when booking is about to open (it learns when from WODBuster), it logs in to WODBuster a few minutes early, gets past the security check with 2Captcha, and books your classes the second the new day opens. It also keeps itself switched on so GitHub doesn't turn it off. You don't need to install anything.

Developers: see [AGENTS.md](AGENTS.md) for technical details and [CHANGELOG.md](CHANGELOG.md) for what changed in each version.

---

## Privacy & cost

- Your email, password and 2Captcha key are stored as encrypted GitHub secrets, and only your workflow can use them
- GitHub Actions is free for public repositories
- 2Captcha is the only paid piece: a couple of dollars lasts months or years at about $1.45 per 1,000 security checks. You are charged only when the check appears

## Disclaimer

This tool is designed for gyms that use WODBuster. Please make sure your gym allows automated bookings, and use it responsibly in line with their booking policies.

## License

ISC — see the [LICENSE](LICENSE) file for details.
