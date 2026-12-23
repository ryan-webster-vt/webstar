# WebStar Analytics

**Live site:** [webstaranalytics.com](https://www.webstaranalytics.com/)

WebStar Analytics produces daily NCAA Division I men's basketball rankings, point spreads, and win probabilities. A Bayesian hierarchical model estimates offensive and defensive efficiencies while accounting for opponent quality and home court advantage. A static website displays rankings, changes from the previous ranking date, today's matchups, and team schedules.

<img src="https://github.com/user-attachments/assets/a3b75fc8-af8a-45a8-a4d0-6ceb4a39dbb7" width="300" />
<img src="https://github.com/user-attachments/assets/47f7b754-e8fc-404a-b870-f2c615cf6f9c" width="400" />

## Architecture

The backend runs as a scheduled, standalone **ECS task on AWS Fargate**. It starts, runs the Python pipeline, and exits; it is not a continuously running ECS service. ECR stores container images, S3 stores pipeline data and website files, and CloudFront serves the public site.

```mermaid
flowchart LR
    Code[Local working directory] --> Build[Docker build]
    Build --> ECR[Amazon ECR]
    Rule[EventBridge daily-pipeline rule] --> Task[ECS task on Fargate]
    ECR --> Task
    Source[Game data via CBBpy] --> Task
    Task -->|Read and write CSVs| S3[Amazon S3]
    Task -->|Request cache invalidation| CF[CloudFront]
    App[Static files in app/] -->|Separate upload| S3
    S3 --> CF
    CF --> Site[webstaranalytics.com]
```

Production configuration verified on **November 8, 2026**:

| Component | Configuration |
| --- | --- |
| AWS region | `us-east-1` |
| ECR repository / ECS cluster | `webstar-analytics` |
| ECS task definition family | `webstar-analytics-td` |
| Pipeline container | `Main`, Linux X86_64 |
| Task resources | 1 vCPU, 3 GiB memory |
| Scheduled executor | EventBridge rule `daily-pipeline`, enabled |
| Schedule | `cron(0 7 * * ? *)`: daily at 07:00 UTC, 2 AM EST / 3 AM EDT |
| Data and website bucket | `webstar-bucket` |
| Website objects | `app/`; CloudFront default root object is `app/index.html` |
| CloudFront distribution | `E22CFGIVNCRQDG` |
| CloudWatch log group | `/ecs/striking-service-o9shj8` |

The EventBridge rule pins a specific task definition revision. Creating a newer revision or moving an ECR tag does not change that target automatically.

An older EventBridge Scheduler schedule, `webstar-ec2-schedule`, also remains enabled and starts EC2 at 8 AM `America/New_York`. It is separate from the Fargate rule. Its instance startup behavior has not been verified here; review it before retiring the EC2 path or assuming that only one pipeline executor is active.

### Daily pipeline

The container runs `python daily_pipeline.py` from `/app/scripts`, with `WEBSTAR_ROOT=/app`. The entry point is [scripts/daily_pipeline.py](scripts/daily_pipeline.py). Steps run sequentially:

1. **Archive results** (`archive_game_results.py`): fetch scores for games in the previous `todays_games.csv` and append deduplicated results and prediction errors to `archived_results.csv`.
2. **Scrape boxscores** (`scrape_data_v2.py`): retrieve yesterday's games using `America/New_York` dates, normalize team names, and append team-game rows to the season master data. Deduplication uses `game_id`, `team`, and `opp_team`.
3. **Fit rankings** (`execute_mcmc.py`): refit the full season's PyMC model using master data and preseason priors. Update rankings history, keeping the latest result for each team and date. This step can take minutes.
4. **Generate matchups** (`scrape_todays_games.py`): use today's rankings to calculate spreads and win probabilities. Write a header-only schedule when there are no games.
5. **Publish team sheets** (`publish_team_sheets.py`): combine season results, saved predictions, and ESPN's upcoming schedule in `team_sheets.json`.
6. **Refresh the cache**: request a `/*` CloudFront invalidation when `CF_DIST_ID` is set. Invalidation completion is asynchronous. If team sheet publication fails, the pipeline still requests the invalidation for the already updated rankings and games.

A propagated exception stops subsequent steps and causes the container to fail. Writes from earlier steps remain in S3; a run is not a transaction across all files.

### Data and season configuration

S3 is the runtime source of truth. These objects live at the bucket root:

| Object | Purpose |
| --- | --- |
| `master_df_<year>.csv` | Season team-game statistics; read and updated by the scraper |
| `preseason_prior_<year>.csv` | Input priors used by the model |
| `current_rankings.csv` | Rankings history; the website shows the latest ranking date |
| `todays_games.csv` | Daily matchups and predictions; input to the next archive step |
| `archived_results.csv` | Historical predictions, scores, and prediction errors |
| `team_sheets.json` | Season schedule, final scores, archived forecasts, and upcoming projections |

The scripts expect their input objects to exist with appropriate schemas; they do not bootstrap an empty bucket. Local `data/*.csv` files are snapshots or inputs for exploration and are **excluded from the Docker image**. Uploading a local CSV to S3 is a separate data change, not part of container deployment.

`data/ncaa_teams.json` is the canonical team list and **is included in the image**. Team names are normalized with `utils/clean_names.py` before joining team data.

The season scraper, rankings model, and team sheets use `SEASON_END_YEAR` in `scripts/runtime_utils.py` (currently `2027` for the 2026–27 season). Update it, prepare the matching master-data and preseason-prior S3 objects, and deploy a new image when changing seasons.

Team names on Rankings and Today's Games link to the current team sheet. Spread,
win probability, and score are relative to the selected team. Completed games use
the saved pregame prediction where available. Upcoming games use the published
game-day forecast or a projection from the latest rankings. Team sheet projections
count actual results against non-Division I teams and assume a Division I win in
confirmed upcoming games against those opponents. The website reads
`/team_sheets.json` after the updated pipeline publishes it.

## Local development and configuration

Use Python 3.11+, Git, and an environment with AWS access:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
```

CBBpy installs from GitHub, so Git must be on PATH. A C++ compiler speeds up PyTensor compilation; the Docker image installs Git and g++ itself.

The pipeline loads a gitignored `.env` from the repository root. Existing process environment variables take precedence.

| Variable | Purpose / default |
| --- | --- |
| `WEBSTAR_S3_BUCKET` | Runtime data bucket; defaults to `webstar-bucket` |
| `CF_DIST_ID` | CloudFront distribution to invalidate; unset skips invalidation |
| `WEBSTAR_ROOT` | Repository-root override; Docker sets `/app` |
| `BEARER_TOKEN` | CFBD API key for college-football exploration, not required for MBB |
| `AWS_PROFILE` | Optional AWS profile for local credentials and deployment helpers |
| `AWS_REGION` | Deployment helper region; defaults to `us-east-1` |
| `ECR_REPOSITORY` | Deployment helper repository; defaults to `webstar-analytics` |

AWS credentials use the standard boto3 / AWS CLI credential chain. In Fargate, application permissions come from the ECS task role. Configure runtime variables and secrets in the ECS task definition; the local `.env` is not copied into the image. The PowerShell deployment helpers read shell variables and command arguments, not the Python `.env` file.

Run the pipeline explicitly when ready to read and write the configured S3 bucket:

```powershell
python scripts/daily_pipeline.py
```

Logs go to stdout and `logs/pipeline.log`. In Fargate, stdout is collected by CloudWatch; the container's local log file is not a durable archive.

### Checks

```powershell
ruff check .
powershell -NoProfile -ExecutionPolicy Bypass -File tests/deploy_to_fargate.Tests.ps1
```

The deployment checks mock AWS and Docker and require neither credentials nor a running Docker daemon. Pytest is configured for `tests/`, but there are currently no Python tests. Exploration notebooks live in `notebooks/mbb/` and `notebooks/cfb/`.

## Deploy the pipeline

Run from the repository root on Windows with PowerShell, AWS CLI v2, Git, and Docker Desktop using Linux containers. Confirm the intended AWS identity first:

```powershell
aws sts get-caller-identity
powershell -File scripts/deploy_to_fargate.ps1
```

This single deployment command:

1. Finds the matching EventBridge Scheduler schedule or scheduled EventBridge rule.
2. Reads the task revision actually referenced by that target and validates Fargate and Linux X86_64 compatibility.
3. Starts Docker Desktop if necessary and builds a `linux/amd64` image.
4. Pushes the image to ECR under a unique `deploy-<timestamp>-<random>` tag.
5. Clones the scheduled task definition into a new revision, changing the selected container image while preserving task roles, resources, environment, and user tags.
6. Updates the existing scheduled target, preserving its other settings, and reads it back to verify that it references the new revision.

**Deployment does not launch a task immediately.** The next enabled scheduled invocation uses the new revision. An already running task keeps its original image. The script also preserves a disabled schedule's state.

The image is built from the **local working directory**, including uncommitted changes allowed by `.dockerignore`; it is not built from a clean Git checkout. Keep the printed image URI and previous/new task definition ARNs as the deployment record.

To select the production target explicitly:

```powershell
powershell -File scripts/deploy_to_fargate.ps1 -RuleName daily-pipeline -ContainerName Main -Region us-east-1
```

Use `-Profile <profile>` for another AWS profile. If multiple executors match, select `-RuleName` and optionally `-TargetId`, or `-ScheduleName` and `-ScheduleGroup`. Use `-ContainerName` when a definition has multiple containers.

These helpers update existing infrastructure; they do not provision the ECS cluster, schedule, networking, IAM roles, S3 website, or CloudFront distribution. The deploying identity needs ECR push access, ECS describe/register access, permissions to read/update the chosen scheduler or rule target, and appropriate `iam:PassRole` permissions. Automatic discovery also needs Scheduler and EventBridge list permissions. The task execution role supports image pulls and logging; the task role needs the application's S3 and optional CloudFront permissions.

### Push an image without updating ECS

```powershell
powershell -File scripts/push_to_ecr.ps1 -PushLatest
```

This helper only builds and publishes the image. Its default tag uses the Git short SHA, adds `-dirty-<timestamp>` for a dirty working tree, and falls back to a timestamp when Git metadata is unavailable. `-PushLatest` also updates `latest`. It does **not** register a task revision or update the schedule. Publishing `latest` does not affect a task pinned to a deployment tag or image digest.

You do not need to run this separately before `deploy_to_fargate.ps1`; that script already calls the image-push helper. Docker must be running for the standalone helper.

## Model performance dashboard

`app/performance.html` evaluates the pregame predictions in `/archived_results.csv`
on the same origin as the website. The Performance link is available on the rankings
and games pages. No pipeline change or frontend build is required; publish the new
HTML, CSS, and JavaScript files with the other files in `app/`.

The dashboard includes winner accuracy, margin MAE/RMSE, home-margin bias, Brier
score, daily trends, probability calibration, and a paginated prediction audit.
Season, date, venue, and team filters apply to all views. It defaults to the latest
season present in the archive and shows archive coverage explicitly. Refresh data
reloads the archive without a browser cache. Invalid records and duplicate game/date
pairs are excluded, and exactly 50% predictions are excluded from directional picks.
The metric definitions and archive limitations are also explained on the page.

The closing-spread benchmark reads ESPN's signed `pointSpread` closing lines
from the same game summary CBBpy uses for final scores. It stores the spread as
`closing_home_spread` with `closing_spread_source` and requires no paid odds API.
Final scores and lines are aligned to the designated home and away teams in the
saved prediction, even if ESPN switches the designations at a neutral site.
The paired model/market MAEs use exactly the same games. ATS compares the side
implied by the model–market difference with the final margin at the market line;
pushes and equal-line passes are shown separately and excluded from win rate.
Missing lines stay missing. This is a retrospective comparison, not betting ROI.

Existing archive rows can be enriched without rerunning the model or replacing
original predictions and scores:

```powershell
python scripts/backfill_closing_spreads.py --since 2026-07-01 --limit 100
python scripts/backfill_closing_spreads.py --since 2026-07-01 --limit 100 --apply
```

The first command previews enrichment without S3 writes. `--apply` saves the
original object under `backups/archived_results/` and uses an ETag conditional
write to avoid overwriting an archive updated during scraping. Regular backfills
skip rows that already have a closing spread. Use `--repair` to recheck final
scores and existing CBBpy lines and recalculate errors for corrected scores.
Use `--repair-spreads` to refresh legacy CBBpy quotes from ESPN's explicit closing
lines while preserving archived scores. Rows remain marked as legacy when ESPN
has no explicit close available.
For example, preview a repair for the November 8 Houston–California game with
`python -m scripts.backfill_closing_spreads --since 2026-11-08 --repair --game-id 401918053`.

Run the calculation checks with Node.js (no dependencies to install):

```powershell
node --test tests/performance.test.cjs
python -m pytest tests/test_closing_spreads.py
```

For a local HTTP preview, serve the repository root and route
`/archived_results.csv` to the local `data/archived_results.csv` snapshot. Production
reads the existing bucket-root archive; local snapshots are not uploaded by this change.

## Deploy the website

Frontend publishing is separate from deploying the Python container. Upload the HTML, JavaScript, and CSS under the bucket's `app/` prefix, matching the pages' `<base href="/app/">`, then invalidate CloudFront:

```powershell
aws s3 sync ./app/ s3://webstar-bucket/app/ --region us-east-1 --dryrun
aws s3 sync ./app/ s3://webstar-bucket/app/ --region us-east-1
aws cloudfront create-invalidation --distribution-id E22CFGIVNCRQDG --paths "/*"
```

CloudFront serves `app/index.html` at the site root. The pages fetch `/current_rankings.csv` and `/todays_games.csv` from the public domain. Existing favicons and manifest files are referenced under `/website-assets/` and are not managed by the commands above. There is no frontend build step.

Today's Games matches a conference when either team belongs to it. The same lookup supplies team logos from ESPN's standings feed. Refresh it when rolling over to a new season, then publish it with the other files under `app/`.

```powershell
python -m scripts.update_team_conferences 2027
```

The sync commands omit `--delete`, preserving other bucket objects. For another environment, update the bucket, distribution, and the hardcoded CSV URLs in `app/rankings.js` and `app/games.js`.

## Verify a deployment and daily run

There are three separate checks: the scheduled revision, the task execution, and the published results.

1. **Scheduled revision:** deployment should exit successfully and print that `daily-pipeline` references the new image. Inspect the live target if needed:

   ```powershell
   aws events list-targets-by-rule --rule daily-pipeline --region us-east-1 --query "Targets[].EcsParameters.TaskDefinitionArn" --output text
   ```

2. **Task execution:** after the scheduled time, open ECS → Clusters → `webstar-analytics` → Tasks. Include stopped tasks, open the newest one, and confirm its task definition revision matches the deployment. Check container exit code `0` and CloudWatch logs for the steps and CloudFront request finishing without errors.

   ```powershell
   aws logs tail /ecs/striking-service-o9shj8 --since 1d --region us-east-1
   ```

3. **Published results:** check S3 modification times and CSV dates, then open the website and confirm rankings and matchups reflect the expected date. If an invalidation was requested, allow it to complete before assessing cache freshness.

For an immediate check, use ECS's **Run new task** action with the intended revision and the same Fargate networking as the scheduled target. This runs the real pipeline and writes production data; avoid overlapping it with another run.

## Roll back

Keep previous task definition revisions and their referenced ECR images. Record the current revision before changing the target.

1. Open EventBridge → Rules → `daily-pipeline` in `us-east-1`.
2. Edit the ECS target to reference the previous known working `webstar-analytics-td` revision; leave the cluster, networking, role, and schedule unchanged.
3. Save, then verify the target ARN with the command above.
4. Check the next task's revision, exit code, and logs.

Changing the schedule affects future invocations, not a task already running. A rollback requires the older task definition to remain runnable and its ECR image to remain available; image cleanup policies should preserve versions needed for recovery.

Rolling back the container **does not restore S3 data or website files**. Restoring those requires retained object versions or backups, if configured. Website rollback is a separate upload of the previous frontend files followed by cache invalidation.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| AWS credentials cannot be verified | Run `aws sts get-caller-identity`; check the selected profile and authentication session. |
| No matching scheduled target | Check region/profile, task family, and `-RuleName` or `-ScheduleName`. |
| Multiple targets or containers match | Supply explicit target selection and `-ContainerName`. |
| Docker does not become ready | Check Docker Desktop, Linux container mode, and the startup timeout/path options. |
| `Docker push failed`, `broken pipe`, or `use of closed network connection` | Inspect the preceding Docker error. During the November 8 deployment, large layer uploads failed through Docker Desktop's internal proxy; retrying and restarting Docker did not resolve it. Uploading the missing layers through AWS multipart APIs from the Windows host allowed deployment to finish. That was a manual workaround, not an automatic fallback in these scripts. |
| Image exists in ECR, but scheduled revision is old | A push alone does not deploy. Run the full deploy helper and verify its final target update. |
| Task fails or results stay stale | Check the task's stopped reason, container exit code, CloudWatch logs, S3 inputs, task-role permissions, and outbound networking. |
| Website code stays old | Upload `app/` separately and invalidate CloudFront; a container deployment does not publish frontend files. |

If deployment fails after registering a revision, inspect the live target before retrying: registration and target updates are separate AWS operations. A failure does not automatically undo an uploaded image or registered revision.

## Repository layout

- `scripts/`: pipeline entry point, data/model steps, and deployment helpers.
- `utils/`: shared team-name normalization.
- `app/`: static rankings and games pages, shared styles, and theme code.
- `data/`: canonical team list plus local CSV snapshots/model inputs.
- `tests/`: standalone deployment checks.
- `notebooks/mbb/`: basketball exploration; `notebooks/cfb/`: early football work.

## Future work

- Integrate sportsbook data to compare model predictions with available lines.

## Author

Ryan Webster — [LinkedIn](https://www.linkedin.com/in/ryan-webster-vt/)

## License

This project is licensed under the MIT License.
