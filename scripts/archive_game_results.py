import io
import logging
import math
import os

import boto3
import pandas as pd
from cbbpy.utils import espn_api

from utils.clean_names import normalize_team_name

logger = logging.getLogger(__name__)
s3 = None
LEGACY_SPREAD_SOURCE = 'CBBpy / ESPN (sportsbook unverified)'
SPREAD_SOURCE = 'CBBpy / ESPN (explicit closing spread)'


def get_bucket_name():
    return os.getenv("WEBSTAR_S3_BUCKET", "webstar-bucket")


def closing_spread(value):
    """Parse a signed spread, preserving pick'em and missing lines."""
    if isinstance(value, str):
        value = value.strip().replace("−", "-")
        if value.lower() in {"pk", "pick", "pick'em", "pickem"}:
            return 0.0
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return float("nan")
    return parsed if math.isfinite(parsed) else float("nan")


def espn_home_closing_spread(summary):
    """Read the signed closing line for the home competitor in the game summary."""
    pickcenter = espn_api._select_pickcenter(summary) or {}
    markets = pickcenter.get('pointSpread') or {}
    if not markets:
        return float('nan')

    competition = summary['header']['competitions'][0]
    teams = {team['homeAway']: str(team['id']) for team in competition['competitors']}
    quotes = {}
    for side in ('home', 'away'):
        odds = pickcenter.get(f'{side}TeamOdds') or {}
        team_id = str(odds.get('teamId') or teams[side])
        if team_id not in teams.values() or team_id in quotes:
            return float('nan')
        close = (markets.get(side) or {}).get('close') or {}
        quotes[team_id] = closing_spread(close.get('line'))

    home = quotes[teams['home']]
    away = quotes[teams['away']]
    if math.isnan(home):
        return -away
    if not math.isnan(away) and home != -away:
        return float('nan')
    return home


def fetch_game_result(game_id):
    # CBBpy 2.2.0 supports parsing an already-fetched summary internally. Reuse it
    # for team/score metadata and read the closing line from that same response.
    game_id = str(int(game_id))
    summary = espn_api._fetch_summary(game_id, 'mens')
    if summary is None:
        return pd.DataFrame()
    game = espn_api._get_game_info_api(game_id, 'mens', summary=summary)
    if not game.empty:
        game['espn_closing_home_spread'] = espn_home_closing_spread(summary)
    return game


def result_columns(games):
    """Keep ESPN's explicit closing spread alongside final scores."""
    results = games[['game_id', 'home_team', 'away_team', 'home_score', 'away_score',
                     'game_day']].copy()
    values = games.get('espn_closing_home_spread', pd.Series(index=games.index, dtype=object))
    results['closing_home_spread'] = values.map(closing_spread)
    if 'game_status' in games:
        final = games['game_status'].fillna('').str.lower().str.startswith('final')
        results.loc[~final, 'closing_home_spread'] = float('nan')
    results['closing_spread_source'] = results['closing_home_spread'].map(
        lambda value: SPREAD_SOURCE if pd.notna(value) else ''
    )
    return results


def align_results(schedule, results, *, skip_team_changes=False):
    """Put final scores and lines in the team order used by the prediction."""
    merged = schedule.merge(results, on='game_id', how='left', suffixes=('', '_result'),
                            validate='many_to_one', indicator=True)
    if merged['_merge'].ne('both').any():
        ids = merged.loc[merged['_merge'].ne('both'), 'game_id'].tolist()
        raise ValueError(f'CBBpy returned no result for scheduled games {ids}')
    home = merged['home_team'].map(normalize_team_name)
    away = merged['away_team'].map(normalize_team_name)
    result_home = merged['home_team_result'].map(normalize_team_name)
    result_away = merged['away_team_result'].map(normalize_team_name)
    same = home.eq(result_home) & away.eq(result_away)
    swapped = home.eq(result_away) & away.eq(result_home) & ~same
    matched = same | swapped
    if (~matched).any():
        ids = merged.loc[~matched, 'game_id'].tolist()
        if not skip_team_changes:
            raise ValueError(f'CBBpy results did not match the scheduled teams for {ids}')
        logger.warning('Skipping results with different teams or TBD opponents for %s', ids)
    merged.loc[swapped, ['home_score', 'away_score']] = merged.loc[
        swapped, ['away_score', 'home_score']
    ].to_numpy()
    merged.loc[swapped, 'closing_home_spread'] *= -1
    return merged.loc[matched].drop(columns=['home_team_result', 'away_team_result', '_merge'])


def calculate_errors(games):
    games['home_dff'] = games['home_score'] - games['away_score']
    games['home_error'] = games['home_dff'] + games['home_team_spread']
    games['home_error_abs'] = games['home_error'].abs()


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
            game = fetch_game_result(game_id)
            if game.empty:
                raise ValueError('CBBpy returned no game metadata')
            results.append(game)
            print(f"Successfully received {game_id}! - {i} / {len(yesterdays_games['game_id'])}")
        except Exception:
            logger.exception('Failed to retrieve %s', game_id)

    if len(results) != len(yesterdays_games):
        raise RuntimeError(
            "Could not retrieve every scheduled game result; leaving the schedule in place for retry."
        )

    results = result_columns(pd.concat(results, ignore_index=True))

    if results[['home_score', 'away_score']].isna().any().any():
        raise RuntimeError("One or more scheduled games do not yet have final scores.")

    # Match the final results to the prediction's designated home and away teams.
    results['game_id'] = results['game_id'].astype('Int64')
    yesterdays_games = align_results(yesterdays_games, results, skip_team_changes=True)
    calculate_errors(yesterdays_games)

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
