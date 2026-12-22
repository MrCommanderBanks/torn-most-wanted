# Torn's Most Wanted — Top 200 Crimes Without Jail

A daily leaderboard of the top 200 Torn players by crimes committed without
jail (total criminal offences minus times jailed), checked across the top 500
offenders so nobody outside the cut-off can sneak in after the subtraction.

Live board: https://mrcommanderbanks.github.io/torn-most-wanted/

## How it updates

- A GitHub Actions workflow runs daily at **00:20 and 03:50 TCT** (UTC).
  Torn personal stats for other players are daily snapshots, so the main
  03:50 run lands after Torn's new-day stats update; the early run only
  publishes if the numbers actually changed.
- The updater pulls the Hall of Fame top 500 by criminal offences, then each
  player's **Jail** and **Criminal Offenses** personal-stat categories
  (about 1,000 paced API calls, under Torn's 100/min limit).
- It writes `data/leaderboard.json`, keeps yesterday's snapshot in
  `data/state.json` for day-over-day movement, and archives each day under
  `data/history/`.
- The page is a static, installable web app (Add to Home Screen). An Android
  APK shell reading the same daily data is planned next.

## Scores

- **Crimes w/o jail** = offences − times jailed. This is the ranking score.
  Note "times jailed" counts every jail trip, including failed busts and
  organised-crime jailings, so the figure is near-exact, not perfect.
- **Adjusted** adds back failed busts, since those jail trips came from
  busting other players out rather than from the player's own crimes.
- **Clean rate** = share of offences that did not end in a jail trip.

## Setup (one time)

1. Create a **Public** access Torn API key (Torn → Settings → API Keys).
2. In this repo: Settings → Secrets and variables → Actions → New repository
   secret. Name: `TORN_API_KEY`. Value: the key.
3. Actions → "Daily Torn update" → Run workflow (optionally with a small
   limit for a test run).

The key lives only in GitHub's encrypted secrets. It is never committed,
logged, or sent to visitors. Log into Torn at least once a week or Torn
auto-disables API keys.

Fan-made board using the Torn API. Not affiliated with Torn.
