# Rankings before a team's first D1 game

Rankings include every team in `data/ncaa_teams.json`. Teams with recorded D1
games use fitted offensive and defensive efficiencies. Teams without D1 games
use their normalized season preseason priors, unchanged, with a 0–0 record.
All teams are ranked together by offensive minus defensive efficiency.

Previously, output started from the fitted offense table and inner-joined game
records, so teams without game rows disappeared even though their priors existed.
The output now starts from the canonical team list. Missing priors fail validation;
missing fitted ratings for teams with results also fail rather than silently
reverting those teams to priors.

A 0–0 row means no games survived normalization and the D1 filter; it is not
proof that the team has not played D1 opponents. On November 16, 2026, an audit
found that the scraped aliases `St. Thomas Tommies` and `LSU New Orleans Privateers`
were missing from the name map. Their archived games had been excluded before
fitting. Both aliases now resolve to their canonical teams. After a name-map
correction, refit the full season: adding prior rows alone cannot recover fitted
ratings or correct their opponents' records and ratings. Do not rewrite archived
pregame predictions using a retrospective refit.

`scripts/rankings_output.py` handles output assembly independently of sampling.
Verify it with `python -m pytest tests/test_rankings_output.py`.

To repair the latest published rankings without refitting or changing historical
predictions:

```powershell
python scripts/backfill_prior_rankings.py --year 2027
python scripts/backfill_prior_rankings.py --year 2027 --apply
```

The repair checks live season data to confirm missing teams have no D1 results,
preserves existing published ratings, adds priors and reranks the latest date.
It backs up the original S3 object and writes conditionally on its ETag to avoid
overwriting a concurrent pipeline update. Invalidate `/current_rankings.csv*`
in CloudFront after applying. Deploy the updated pipeline image so future daily
runs continue to include these teams.
