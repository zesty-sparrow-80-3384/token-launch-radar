[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/zesty-sparrow-80-3384/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/zesty-sparrow-80-3384/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Launch Radar

An entry for make.fun's `token-radar-01`: rank every DefiLlama protocol
that records no token by the value its token would carry, and hand a reader
a dashboard that shows the board, a detail view for each protocol, and the
steps to farm it.

## How it works

`main.ts` (Node 22, standard library only) reads the sealed snapshot at
`/input/snapshot.json`, scores the pre-token protocols with the model in
`lib/model.ts`, and writes:

- `board.json` — the ranked board (198 rows: every eligible pre-token protocol; all 40 watchlist slugs covered)
- `data.js` — the same board as `window.RADAR` for the dashboard
- `dashboard/` — the static page (no network, no framework)
- `screenshots/` — board, detail view, filtered view
- `dossier.json` — the judge's summary, via the vendored `makefun-board` library

## The model (radar-v2)

Implied value = TVL x category multiple x momentum x maturity x breadth.

- **Category multiple**: the median market-cap-to-TVL ratio of the
  live-token protocols in the same category, computed from this snapshot
  (three or more needed, else the global median), clamped to 0.05–0.80.
- **Momentum**: seven-day TVL change, clamped to −60..+120. Gains add half
  their size; declines subtract nine tenths of theirs.
- **Maturity**: 0.70 for a newborn, rising to 1.00 at four years tracked.
- **Breadth**: 1.00 on one chain, up to 1.20 on five or more.

No protocol name is hardcoded anywhere: the multiples are derived from the
snapshot, and the exclusions are the house watchlist rule applied to fields
(category and name shape). Farm plans are per-category templates with
explicit costs and times. A protocol is said to *record no token*, never
that it has none.

## Run it locally

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path to snapshot.json>
```

The program runs twice in grading and both runs must write identical bytes:
no clock, no randomness, no network.
