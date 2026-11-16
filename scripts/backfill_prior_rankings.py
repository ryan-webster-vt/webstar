"""Preview or repair the latest rankings with priors for teams without D1 games."""

import argparse
import io
import json
from datetime import UTC, datetime

import boto3
import pandas as pd

try:
    from rankings_output import build_rankings
    from runtime_utils import resolve_repo_path
except ModuleNotFoundError:
    from scripts.rankings_output import build_rankings
    from scripts.runtime_utils import resolve_repo_path

from utils.clean_names import normalize_team_name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bucket', default='webstar-bucket')
    parser.add_argument('--year', type=int, default=2027)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    s3 = boto3.client('s3')

    def read(key):
        obj = s3.get_object(Bucket=args.bucket, Key=key)
        body = obj['Body'].read()
        return pd.read_csv(io.BytesIO(body)), obj, body

    history, original, body = read('current_rankings.csv')
    preseason, _, _ = read(f'preseason_prior_{args.year}.csv')
    games, _, _ = read(f'master_df_{args.year}.csv')
    teams = json.loads(resolve_repo_path('data', 'ncaa_teams.json').read_text())
    latest_date = history['Date'].max()
    latest = history[history['Date'].eq(latest_date)].copy()
    season = pd.Timestamp(latest_date).year + (pd.Timestamp(latest_date).month >= 7)
    if season != args.year:
        raise ValueError(f'Latest ranking season is {season}, not {args.year}.')
    games['team'] = games['team'].map(normalize_team_name)
    games['opp_team'] = games['opp_team'].map(normalize_team_name)
    games = games[games['team'].isin(teams) & games['opp_team'].isin(teams)]
    missing = sorted(set(teams) - set(latest['Team']))
    if set(missing) & set(games['team']):
        raise ValueError('Missing teams have D1 results; a model refit is required.')
    preseason['team'] = preseason['team'].map(normalize_team_name)
    preseason = preseason.set_index('team')[['adjoffeff', 'adjdefeff']]
    if not preseason.index.is_unique:
        raise ValueError('Duplicate normalized preseason teams.')
    records = latest.set_index('Team')[['W', 'L']]
    off = latest[['Team', 'AdjOffEff']].copy()
    defense = latest[['Team', 'AdjDefEff']].copy()
    off['AdjOffEff'] /= 100
    defense['AdjDefEff'] /= 100
    repaired = build_rankings(off, defense, records, preseason, teams, latest_date)
    # Published component efficiencies are rounded; preserve the separately rounded
    # total and all existing ratings instead of reconstructing played-team ratings.
    repaired = repaired.set_index('Team')
    metrics = ['Total', 'W', 'L', 'AdjOffEff', 'AdjDefEff']
    repaired.update(latest.set_index('Team')[metrics])
    repaired = repaired.reset_index().sort_values(['Total', 'Team'], ascending=[False, True])
    repaired['Rank'] = range(1, len(repaired) + 1)
    repaired = repaired[history.columns]
    print(f'{latest_date}: {len(latest)} -> {len(repaired)} teams; missing: {missing}')
    print(repaired[repaired['Team'].isin(missing)].to_string(index=False))
    if not args.apply or not missing:
        print('No write. Use --apply to save missing prior rows.')
        return
    backup = f'backups/current_rankings/{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}.csv'
    s3.put_object(Bucket=args.bucket, Key=backup, Body=body, ContentType='text/csv')
    result = pd.concat([history[history['Date'].ne(latest_date)], repaired], ignore_index=True)
    s3.put_object(Bucket=args.bucket, Key='current_rankings.csv',
                  Body=result.to_csv(index=False).encode(), ContentType='text/csv',
                  IfMatch=original['ETag'])
    print(f'Saved current_rankings.csv. Original backed up to {backup}')


if __name__ == '__main__':
    main()
