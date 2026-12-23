"""Publish completed games and upcoming projections for the team sheets."""

import csv
import io
import json
import math
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from urllib.error import HTTPError, URLError
from urllib.request import urlopen
from zoneinfo import ZoneInfo

import boto3

try:
    from runtime_utils import SEASON_END_YEAR, resolve_repo_path
    from scrape_todays_games import get_bucket_name, home_team_spread, home_team_wp
except ModuleNotFoundError:
    from scripts.runtime_utils import SEASON_END_YEAR, resolve_repo_path
    from scripts.scrape_todays_games import get_bucket_name, home_team_spread, home_team_wp

from utils.clean_names import normalize_team_name

EASTERN = ZoneInfo("America/New_York")
SCOREBOARD = (
    "https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard"
)


def csv_date(value):
    value = (value or "").strip()
    for candidate, pattern in (
        (value[:10], "%Y-%m-%d"), (value, "%B %d, %Y"), (value, "%m/%d/%Y"),
    ):
        try:
            return date(*time.strptime(candidate, pattern)[:3])
        except ValueError:
            continue
    return None


def number(value):
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def game_record(game_id, day, home, away, neutral, **details):
    identifier = re.fullmatch(r"(\d+)(?:\.0+)?", str(game_id).strip())
    home = normalize_team_name((home or "").strip()) or "TBD"
    away = normalize_team_name((away or "").strip()) or "TBD"
    if not identifier or not day or home == away:
        return None
    return dict(
        id=identifier[1], date=day.isoformat(), home=home, away=away,
        neutral=str(neutral).lower() in {"true", "1", "1.0"}, **details,
    )


def final_scores(home, away):
    home, away = number(home), number(away)
    if home is not None and away is not None and home != away and min(home, away) >= 0:
        return [int(home), int(away)]
    return None


def inactive_espn_team(competitor):
    """Distinguish named non-Division I opponents from bracket placeholders."""
    team = competitor.get("team", {})
    return team.get("isActive") is False and bool(
        re.fullmatch(r"[1-9]\d*", str(team.get("id", "")))
    )


def scoreboard_day(day):
    url = f"{SCOREBOARD}?dates={day:%Y%m%d}&groups=50&limit=500"
    for attempt in range(3):
        try:
            with urlopen(url, timeout=20) as response:
                events = json.load(response)["events"]
            break
        except (URLError, TimeoutError) as error:
            permanent = isinstance(error, HTTPError) and error.code not in {429, 500, 502, 503, 504}
            if attempt == 2 or permanent:
                raise
            time.sleep(2 ** attempt)
    if len(events) >= 500:
        raise ValueError(f"ESPN scoreboard reached its event limit for {day}")
    games = []
    for event in events:
        competition = event["competitions"][0]
        teams = {team["homeAway"]: team for team in competition["competitors"]}
        home, away = teams.get("home", {}), teams.get("away", {})
        status = competition["status"]["type"]
        scores = final_scores(home.get("score"), away.get("score")) if status["completed"] else None
        tipoff = competition["date"] if competition.get("timeValid") else None
        game_day = datetime.fromisoformat(tipoff).astimezone(EASTERN).date() if tipoff else day
        game = game_record(
            event["id"], game_day, home.get("team", {}).get("displayName"),
            away.get("team", {}).get("displayName"), competition.get("neutralSite"),
            status="Final" if scores else status["description"], scores=scores, tipoff=tipoff,
            scheduled=status["name"] == "STATUS_SCHEDULED",
            inactive_home=inactive_espn_team(home), inactive_away=inactive_espn_team(away),
            conference=(
                bool(competition["conferenceCompetition"])
                and competition.get("type", {}).get("abbreviation") != "TRNMNT"
            ) if "conferenceCompetition" in competition else None,
        )
        if game:
            games.append(game)
    return games


def fetch_scoreboard(first, last, historical_days=()):
    days = {first + timedelta(days=i) for i in range((last - first).days + 1)}
    with ThreadPoolExecutor(max_workers=8) as pool:
        return [game for games in pool.map(scoreboard_day, sorted(days.union(historical_days)))
                for game in games]


def attach_prediction(game, saved, source):
    spread = number(saved.get("home_team_spread"))
    home_wp = number(saved.get("home_team_wp"))
    away_wp = number(saved.get("away_team_wp"))
    if home_wp is None and away_wp is not None:
        home_wp = round(100 - away_wp, 2)
    if away_wp is None and home_wp is not None:
        away_wp = round(100 - home_wp, 2)
    if spread is None and home_wp is None:
        return
    saved_home = normalize_team_name(saved["home_team"])
    saved_away = normalize_team_name(saved["away_team"])
    if (game["home"], game["away"]) == (saved_away, saved_home):
        spread = -spread if spread is not None else None
        home_wp, away_wp = away_wp, home_wp
    elif (game["home"], game["away"]) != (saved_home, saved_away):
        return
    game["prediction"] = {"source": source, "spread": spread, "probabilities": [home_wp, away_wp]}


def build_team_sheets(
    master, archive, daily, rankings, scoreboard, canonical, today, season, previous=(),
):
    start, end = date(season - 1, 7, 1), date(season, 6, 30)
    games = {}

    def in_season(game):
        return (
            game is not None and start.isoformat() <= game["date"] <= end.isoformat()
            and (game["home"] in canonical or game["away"] in canonical)
        )

    for row in master:
        team, opponent = row["team"], row["opp_team"]
        home = normalize_team_name(row["home_team"]) == normalize_team_name(team)
        scores = final_scores(row["team_pts"], row["opp_pts"])
        if scores:
            game = game_record(
                row["game_id"], csv_date(row["game_day"]),
                team if home else opponent, opponent if home else team, row["is_neutral"],
                status="Final", scores=scores if home else scores[::-1],
            )
            if in_season(game):
                games.setdefault(game["id"], game)

    saved_archive = {}
    for row in archive:
        scores = final_scores(row["home_score"], row["away_score"])
        if scores:
            game = game_record(
                row["game_id"], csv_date(row["game_day"]) or csv_date(row.get("date")),
                row["home_team"], row["away_team"], row["is_neutral"],
                status="Final", scores=scores,
            )
            if in_season(game):
                games[game["id"]] = game
                saved_archive[game["id"]] = row

    conference_by_id = {
        game["id"]: game["conference"] for game in previous if game.get("scores")
        and isinstance(game.get("conference"), bool)
    }
    for incoming in scoreboard:
        if in_season(incoming):
            if isinstance(incoming.get("conference"), bool):
                conference_by_id[incoming["id"]] = incoming["conference"]
            existing = games.get(incoming["id"])
            if not existing or not existing.get("scores") or incoming.get("scores"):
                games[incoming["id"]] = incoming.copy()

    for row in daily:
        day = csv_date(row.get("date"))
        game = game_record(
            row["game_id"], day, row["home_team"], row["away_team"], row["is_neutral"],
            status="Scheduled", scheduled=True,
        )
        if in_season(game) and day == today:
            existing = games.setdefault(game["id"], game)
            if existing["date"] == game["date"]:
                attach_prediction(existing, row, "Game day")

    for identifier, row in saved_archive.items():
        attach_prediction(games[identifier], row, "Archived")

    rating_rows = [(csv_date(row["Date"]), row) for row in rankings]
    ratings_date = max((day for day, _ in rating_rows if day and start <= day <= today), default=None)
    ratings = {
        row["Team"]: number(row["Total"]) for day, row in rating_rows
        if ratings_date is not None and day == ratings_date
    }
    for game in games.values():
        game["conference"] = conference_by_id.get(game["id"])
        scheduled = game.pop("scheduled", False)
        inactive_home = game.pop("inactive_home", False)
        inactive_away = game.pop("inactive_away", False)
        home_d1 = game["home"] in canonical
        away_d1 = game["away"] in canonical
        confirmed_non_d1 = (
            home_d1 and inactive_away and not away_d1 and game["away"] != "TBD"
            or away_d1 and inactive_home and not home_d1 and game["home"] != "TBD"
        )
        if confirmed_non_d1:
            game["conference"] = False
            if scheduled and not game.get("scores") and game["date"] >= today.isoformat():
                game["prediction"] = {
                    "source": "Non-Division I assumption", "spread": None,
                    "probabilities": [100, 0] if home_d1 else [0, 100],
                }
            continue

        home, away = ratings.get(game["home"]), ratings.get(game["away"])
        if (
            scheduled and game["date"] >= today.isoformat() and "prediction" not in game
            and home is not None and away is not None
        ):
            margin = home_team_spread(home, away, game["neutral"])
            probability = float(home_team_wp(margin)) * 100
            game["prediction"] = {
                "source": "Projected",
                "spread": round(-margin, 1),
                "probabilities": [round(probability, 2), round(100 - probability, 2)],
            }

    ordered = sorted(
        games.values(), key=lambda game: (game["date"], game.get("tipoff") or "", game["id"]),
    )
    return {
        "season": season, "as_of": today.isoformat(), "games": ordered,
        "ratings_date": ratings_date.isoformat() if ratings_date else None,
    }


def main():
    client = boto3.client("s3")
    bucket = get_bucket_name()
    today = datetime.now(EASTERN).date()
    season = SEASON_END_YEAR

    def read(key):
        response = client.get_object(Bucket=bucket, Key=key)
        return list(csv.DictReader(io.StringIO(response["Body"].read().decode("utf-8-sig"))))

    try:
        snapshot = client.get_object(Bucket=bucket, Key="team_sheets.json")
        previous_snapshot = json.loads(snapshot["Body"].read())
    except client.exceptions.NoSuchKey:
        previous_snapshot = {}
    previous = previous_snapshot.get("games", []) if previous_snapshot.get("season") == season else []
    classified = {game["id"] for game in previous if game.get("scores")
                  and isinstance(game.get("conference"), bool)}

    master = read(f"master_df_{season}.csv")
    archive = read("archived_results.csv")
    start = date(season - 1, 7, 1)
    historical_days = set()
    for row in (*master, *archive):
        day = csv_date(row["game_day"])
        if day and start <= day < today and str(row["game_id"]).split(".")[0] not in classified:
            # CBBpy records historical dates in Pacific time, so check the next Eastern date too.
            historical_days.update((day, day + timedelta(days=1)))

    canonical = set(json.loads(resolve_repo_path("data", "ncaa_teams.json").read_text(encoding="utf-8")))
    payload = build_team_sheets(
        master, archive,
        read("todays_games.csv"), read("current_rankings.csv"),
        fetch_scoreboard(max(today - timedelta(days=1), start), date(season, 4, 30), historical_days),
        canonical, today, season, previous,
    )
    client.put_object(
        Bucket=bucket, Key="team_sheets.json", Body=json.dumps(payload, allow_nan=False),
        ContentType="application/json",
    )


if __name__ == "__main__":
    main()
