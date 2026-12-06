import io
import math
import os

import boto3
import cbbpy.mens_scraper as s
import pandas as pd

s3 = None


def get_bucket_name():
    return os.getenv("WEBSTAR_S3_BUCKET", "webstar-bucket")


def closing_spread(value):
    """Parse CBBpy's signed home spread, preserving pick'em and missing lines."""
    if isinstance(value, str):
        value = value.strip().replace("−", "-")
        if value.lower() in {"pk", "pick", "pick'em", "pickem"}:
            return 0.0
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return float("nan")
    return parsed if math.isfinite(parsed) else float("nan")


def result_columns(games):
    """Keep the source spread alongside final scores without changing model predictions.

    CBBpy does not expose a sportsbook or a closing timestamp. Its postgame
    home_point_spread is a closing-line benchmark, not a verified FanDuel quote.
    """
    results = games[['game_id', 'home_score', 'away_score', 'game_day']].copy()
    values = games.get('home_point_spread', pd.Series(index=games.index, dtype=object))
    results['closing_home_spread'] = values.map(closing_spread)
    if 'game_status' in games:
        final = games['game_status'].fillna('').str.lower().str.startswith('final')
        results.loc[~final, 'closing_home_spread'] = float('nan')
    results['closing_spread_source'] = results['closing_home_spread'].map(
        lambda value: 'CBBpy / ESPN (sportsbook unverified)' if pd.notna(value) else ''
    )
    return results


def main():
    global s3
    s3 = boto3.client('s3')
    bucket = get_bucket_name()
    # Retrieve yesterday's games
    obj = s3.get_object(Bucket=bucket, Key='todays_games.csv')
    yesterdays_games = pd.read_csv(io.BytesIO(obj['Body'].read()))

    if len(yesterdays_games) == 0:
        print("No games to archive. Aborting...")
        return

    # Retrieve results of yesterday's games
    results = []

    for i, game_id in enumerate(yesterdays_games['game_id'], start=1):
        try:
            game, _, _ = s.get_game(game_id, box = False, pbp = False)
            results.append(game)
            print(f"Successfully received {game_id}! - {i} / {len(yesterdays_games['game_id'])}")
        except Exception as e:
            print(f"Failed to retrieve {game_id}: {e}")

    if len(results) != len(yesterdays_games):
        raise RuntimeError(
            "Could not retrieve every scheduled game result; leaving the schedule in place for retry."
        )

    results = result_columns(pd.concat(results, ignore_index=True))

    if results[['home_score', 'away_score']].isna().any().any():
        raise RuntimeError("One or more scheduled games do not yet have final scores.")

    # Merge results onto yesterday's games
    results['game_id'] = results['game_id'].astype('Int64')
    yesterdays_games = pd.merge(yesterdays_games, results, on='game_id')

    yesterdays_games['home_dff'] = yesterdays_games['home_score'] - yesterdays_games['away_score']
    yesterdays_games['home_error'] = yesterdays_games['home_dff'] - (yesterdays_games['home_team_spread'] * -1)
    yesterdays_games['home_error_abs'] = abs(yesterdays_games['home_error'])

    # Concat onto existing archive
    obj = s3.get_object(Bucket=bucket, Key='archived_results.csv')
    archived_results = pd.read_csv(io.BytesIO(obj['Body'].read()))
    archived_results = pd.concat([archived_results, yesterdays_games], ignore_index=True)
    archived_results = archived_results.drop_duplicates(subset=["game_id", 'game_day'])

    # Save onto S3
    csv_buffer = io.StringIO()
    archived_results.to_csv(csv_buffer, index=False)
    s3.put_object(
        Bucket = bucket,
        Key = 'archived_results.csv',
        Body = csv_buffer.getvalue()
    )

if __name__ == "__main__":
    main()
