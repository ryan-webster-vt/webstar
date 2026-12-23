import io
import os
from datetime import datetime
from zoneinfo import ZoneInfo

import boto3
import cbbpy.mens_scraper as s
import numpy as np
import pandas as pd
from scipy.stats import norm

from utils.clean_names import normalize_team_name

s3 = None
OUTPUT_COLUMNS = [
    'game_id', 'home_team', 'away_team', 'is_neutral', 'game_time', 'tv_network',
    'home_team_rating', 'away_team_rating', 'home_team_spread', 'home_team_wp',
    'away_team_wp', 'home_team_spread_display', 'date',
]


def get_bucket_name():
    return os.getenv("WEBSTAR_S3_BUCKET", "webstar-bucket")


def save_schedule(schedule) -> None:
    csv_buffer = io.StringIO()
    schedule.to_csv(csv_buffer, index=False)
    s3.put_object(
        Bucket=get_bucket_name(),
        Key='todays_games.csv',
        Body=csv_buffer.getvalue(),
    )

def home_team_spread(home, away, neutral) -> float:
    spread = (home - away) * 0.679
    spread += np.logical_not(neutral) * 2.9
    return spread

def home_team_wp(home_spread):
    home_wp = 1 - norm.cdf(0, loc=home_spread, scale=10)
    return home_wp

def scrape_games():
    today = datetime.now(ZoneInfo("America/New_York"))
    todays_games_ids = s.get_game_ids(date=today)

    # Abrupt if no games found
    if len(todays_games_ids) == 0:
        return None
    
    games = []
    failed_game_ids = []

    for i, game_id in enumerate(todays_games_ids, start=1):
        try:
            game, _, _ = s.get_game(game_id, box = False, pbp = False)
            games.append(game)
            print(f'Successfully recieved {game_id}! - {i} / {len(todays_games_ids)}')
        except Exception as e:
            failed_game_ids.append(game_id)
            print(f"Failed to retrieve {game_id}: {e}")

    if failed_game_ids:
        raise RuntimeError(
            "Failed to retrieve today's game data for: "
            + ", ".join(map(str, sorted(failed_game_ids)))
        )

    schedule = pd.concat(games, ignore_index=True)

    return schedule

def calculate_spreads_wp(schedule):
    # Read rankings data from S3
    obj = s3.get_object(Bucket=get_bucket_name(), Key='current_rankings.csv')
    current_rankings = pd.read_csv(io.BytesIO(obj['Body'].read()))

    # Filter by today's data
    current_rankings['Date'] = pd.to_datetime(current_rankings['Date'], format='mixed').dt.date
    today = datetime.now(ZoneInfo("America/New_York")).date()
    current_rankings = current_rankings[current_rankings['Date'] == today]

    # Select necessary cols, normalize teams name
    cols = ['game_id', 'home_team', 'away_team', 'is_neutral', 'game_time', 'tv_network']
    schedule = schedule[cols]
    schedule['home_team'] = schedule['home_team'].apply(normalize_team_name)
    schedule['away_team'] = schedule['away_team'].apply(normalize_team_name)

    # Map teams net values onto schedule
    team_rating_map = current_rankings.set_index('Team')['Total']
    print(team_rating_map)
    schedule['home_team_rating'] = schedule['home_team'].map(team_rating_map)
    schedule['away_team_rating'] = schedule['away_team'].map(team_rating_map)

    # Calculate home win spreads/wp
    schedule['home_team_spread'] = home_team_spread(schedule['home_team_rating'], schedule['away_team_rating'], schedule['is_neutral'])
    schedule['home_team_wp'] = home_team_wp(schedule['home_team_spread'])
    schedule['away_team_wp'] = 1 - schedule['home_team_wp']
    schedule['home_team_spread'] = schedule['home_team_spread'] * -1

    # Clean up
    schedule[['home_team_wp', 'away_team_wp']] = (schedule[['home_team_wp', 'away_team_wp']] * 100).round(2)
    schedule['home_team_spread'] = schedule['home_team_spread'].round(1)

    # Add team label for spread
    schedule['home_team_spread_display'] = (
    schedule['home_team'] + ' ' +
    np.where(
        schedule['home_team_spread'] > 0,
        '+' + schedule['home_team_spread'].astype(str),
        schedule['home_team_spread'].astype(str)
    )
)

    schedule['date'] = datetime.now(ZoneInfo("America/New_York"))

    return schedule

def main():
    global s3
    s3 = boto3.client('s3')
    try:
        schedule = scrape_games()
        if schedule is None:
            save_schedule(pd.DataFrame(columns=OUTPUT_COLUMNS))
            return
    except Exception:
        # Propagate failures so the orchestrator does not publish stale data.
        raise
    
    final_schedule = calculate_spreads_wp(schedule)

    save_schedule(final_schedule)

if __name__ == "__main__":
    main()
