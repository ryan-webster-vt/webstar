# ATS trends and assumed returns

The Performance dashboard (`app/performance.html`) shows daily and cumulative ATS
win rate and net units for the selected season, date range, venue, and team. Each
cumulative series starts fresh at the beginning of the filtered range.

ATS picks use the model side against the archived closing home spread. Win rate
is wins divided by wins plus losses; cumulative win rate uses the running counts,
not an average of daily rates. Pushes and equal-line passes do not affect win rate.
Missing closing lines are excluded.

Returns assume **1 unit risked per pick at -110 odds**: a win earns `100 / 110`
units, a loss costs 1 unit, and a push earns 0. Units staked includes pushes;
passes and games without a closing line have no stake. Return on stake is net
units divided by units staked. These are hypothetical results at assumed odds.

Charts show archived game dates. A date without graded picks has no daily win
rate and contributes zero net units; cumulative totals carry forward. Both net
unit series share an axis that includes negative results and zero. Point tooltips
include the date, series value, and daily ATS record.

Run calculation and rendering checks with:

```powershell
node --test tests/performance*.test.cjs
```

Publish the four `app/performance*` assets under the production bucket's `app/`
prefix, then invalidate CloudFront. No model run or pipeline deployment is needed.
