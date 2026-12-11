# Solstice

**A day-by-day holiday planner for HSC and A Level students, built as Orbit's companion. Plan study, exercise, chores and rest, get reminders, track goals, and see what is due when term starts.**

**[Open Solstice](https://venus-beetroot.github.io/Solstice-App/)** then add it to your home screen.

Solstice is a single HTML file with no framework and no build step, the same as Orbit. It works offline, needs no account, and links to Orbit when you sign in with your Orbit account.

## What it does

**Today.** A countdown to the first day back, a strip of every day in the holidays, and the selected day's plan. Tick activities off, tap one to edit it, or use the bin icon to delete it (a toast lets you undo). An "Up next" card shows what is coming and how long until it starts.

**Activities.** Each one has a name, a category (Study, Exercise, Chores, Rest, Social, Other, all editable), a date, an optional start time, a length and an optional reminder. Study activities can also carry a subject and an Orbit link.

**Repeats.** Every day, weekdays, weekends, weekly on chosen days, or fortnightly on chosen days, until a set date (the day before term, by default). Fortnightly counts from the week the activity starts, and the form lists the first few dates so you can check it lands on the right weeks. Editing or deleting a repeating activity asks whether to change just that day, that day and later ones, or the whole series. Deleting a whole series keeps the days you already ticked, so your streaks and totals stay honest.

**Day templates.** Save a day you liked and drop it onto another day, the rest of a week's weekdays, or every day of a week. Two starters are included: Study day and Light day.

**Balance check.** Each day shows planned time by category, done versus not yet done. Solstice flags heavy days (over a daily cap you set, 8 hours by default), days that are mostly study with no exercise, and three days in a row with no exercise planned.

**Week.** Seven rows with a bar per day, totals per category compared with last week, and streaks (consecutive days with something ticked in a category).

**Goals.** Targets in hours or sessions, over the whole holidays or every week, optionally limited to one category or one subject. The bar shows done (solid) and planned but not done (striped), with pace: on track or behind, how much a week you need from here, and whether your plan covers the target.

**Train.** A daily bodyweight routine that needs only the floor and a wall, aimed at fat loss, muscle and posture. Monday to Saturday alternate Workout A (push-ups, squats, pike push-ups, lunges, dead bugs) and Workout B (glute bridges, single-leg deadlifts, reverse snow angels, side planks, bird dogs). Sunday is a recovery and mobility day. Every session has a warm-up, strength sets, a posture block (wall angels, chin tucks, chest and hip flexor stretches) and, on A and B, a 7 minute finisher. A full session is about 40 minutes; the short version is about 25.

- Every strength move has 3 to 5 levels, from wall push-ups up to archer push-ups, for example. When every set hits the top of the rep range two sessions running (or straight away if you rate it Easy), the summary offers the next level. Missing the bottom of the range twice offers a step down.
- Every move, at every level, has a looping animated figure showing the movement: in the player, in the rest screen's "up next" preview, and next to each level in the exercise sheet. They are drawn in code, so they work offline and follow the light and dark themes. If your phone is set to reduce motion, they stay still until you tap them.
- Each exercise level can also hold a link to a real demo video you trust. Paste it in the exercise sheet (there is a YouTube search shortcut to find one); the player then shows "Watch your demo video". Links sync across your devices.
- The guided player runs the timers for you, with countdown beeps, a side-switch cue, rest timers, a stopwatch for holds, and a rep counter that remembers last session's numbers. Your screen stays on while it runs.
- Saving a workout ticks off that day's workout block, or adds a finished Exercise activity, so it counts towards streaks, weekly totals and goals. "Add daily" on the Train tab schedules it every day with a reminder.

**Reminders.** Push notifications that arrive even when Solstice is closed (see Push reminders below), plus an in-app banner with Done and Snooze while it is open.

## Orbit link

Orbit is never changed. Solstice reads two things from it:

1. **Assignments** that are not complete, with their due date shown as "week 2 of term" and a Plan button that creates a study block linked to that assignment. Each assignment shows how many blocks you have planned and how much you have done. The Orbit tab shows a badge for assignments due in the first four weeks of term with nothing planned.
2. **Error log** mistakes that are not mastered, counted per subject, with a button to schedule a drill block.

There are two ways the link works:

| Situation | How Solstice reads Orbit |
|-----------|--------------------------|
| Signed in with the Orbit account | Reads the `orbit_profiles` row through Supabase. Works across devices and as installed apps. |
| Not signed in, same browser | Reads Orbit's local storage directly. This only works because both apps are hosted on `venus-beetroot.github.io`, so they share an origin. |

On iPhone and iPad, each home screen app gets its own storage, so two installed apps can't see each other locally. Signing in is the way to link them there.

## Accounts and sync (optional)

Solstice uses Orbit's Supabase project, so the same email and password work in both apps. One sign-in reads Orbit and syncs your holiday plan between devices.

**One-time setup.** In the Supabase SQL Editor for the Orbit project, run:

```sql
create table if not exists solstice_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table solstice_profiles enable row level security;

create policy "Users manage own holiday plan" on solstice_profiles
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

Until this is run, signing in still links Orbit, and the holiday plan stays on the device. Settings says so.

**How sync handles conflicts.** Every activity, goal, template and category carries its own timestamp. When two copies meet, the newer version of each item wins, and deletions are kept as tombstones so a delete on your phone removes the item on your iPad too. Edits to different items on different devices both survive. Only two edits to the same activity resolve to the more recent one.

## Push reminders

With push on, reminders arrive even when Solstice is closed. Every minute Supabase checks your synced plan for reminders that are due and sends them through Apple's or Google's push service.

**How it works.** When you turn on push in Settings, the device registers a private push address in the `solstice_push` table. A Supabase Cron job runs every minute; if a reminder is due, it calls the `solstice-push` Edge Function. The function encrypts the message (RFC 8291, aes128gcm), signs it (VAPID, RFC 8292) and posts it to the device's push service. Each reminder is marked as sent so it never goes out twice, and a device that has gone away is removed automatically.

**No secrets to manage.** The signing key and the cron password are generated inside the Supabase project on first run and kept in Vault. Neither appears in this repo, and the app fetches the public half of the key from the function.

**One-time setup** (in Orbit's Supabase project):

1. SQL Editor: run [`supabase/setup.sql`](supabase/setup.sql). It is safe to run again, and it also creates the holiday sync table.
2. Edge Functions: create a function named `solstice-push` from [`supabase/functions/solstice-push/index.ts`](supabase/functions/solstice-push/index.ts), then turn **JWT verification off** for it. The every-minute job sends no user token, so the function checks its callers itself: the job by its Vault password, a test push by the signed-in user's token.
3. On each phone or iPad: add Solstice to the Home Screen, open it from there, sign in, and turn on Settings, Reminders, Push notifications. "Send a test push" checks the whole chain.

**Limits.** Needs iOS 16.4 or later on iPhone and iPad, installed to the Home Screen. Reminders arrive within about a minute of their time, follow the plan as it syncs, and skip anything already ticked off. Without push, reminders only fire while Solstice is open, and a reminder that came due while it was closed shows as "Missed" when you return.

## Dates

Date fields use Solstice's own calendar by default, the same fix Orbit uses. Some browsers show a date picker that never hands the chosen date back to the page, so the field looks like it worked but nothing saves. Tapping a date opens a month view with your holidays shaded, plus a Today button. If you'd rather have the browser's picker, switch it per device in Settings, under Appearance, "Date picker on this device".

## Holiday dates

The defaults are NSW public schools (Eastern division): holidays from Friday 18 December 2026, students back Wednesday 3 February 2027. Many private and Catholic schools return around 28 January, so set your own dates in Settings.

## Install

**iPhone and iPad:** open the link in Safari, tap Share, then **Add to Home Screen**. Do this before turning on notifications, as iOS only allows them for installed apps.

**Mac:** Safari, File, **Add to Dock**. In Chrome or Edge, use the install icon in the address bar.

**Windows and Android:** open in Chrome or Edge and use the install prompt.

## Deploy

1. Create a repository called `Solstice-App` under `venus-beetroot`.
2. Upload every file in this folder to the root of the repository.
3. In **Settings > Pages**, deploy from the `main` branch, root folder.
4. It goes live at `https://venus-beetroot.github.io/Solstice-App/`.

To ship an update, bump `CACHE` at the top of `sw.js`, then push. The page loads network-first, so anyone online gets the new version next time they open it.

## Files

```
index.html            the whole app: UI, logic, themes, sync
sw.js                 service worker: offline cache, notification taps
manifest.webmanifest  install metadata
icon-*.png            app icons
```

Useful places in `index.html`: `SYNC` holds the Supabase settings, `DEFAULT_HOL_START` and `DEFAULT_TERM` the default dates, `defaultCats` and `defaultTemplates` the starting categories and templates, `dayStats` the balance rules, and `goalProgress` the pace maths. To run it locally, use `python3 -m http.server 8000` in this folder and open http://localhost:8000.

## Privacy

Without an account, everything stays on the device in browser storage. With an account, the holiday plan is stored in the Orbit Supabase project under row-level security, so each account can only read and write its own row. Orbit data is fetched read-only and cached on the device. Backups (Settings, Export backup) are a complete copy of your plan.
