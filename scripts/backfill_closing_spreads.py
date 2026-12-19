"""Backfill CBBpy spreads or repair archived results in the prediction's team order.

Defaults to a dry run. --apply saves an S3 backup and conditionally writes the
enriched archive only if the source object has not changed during scraping.
"""

import argparse
import io
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime

import boto3
import pandas as pd
from dotenv import load_dotenv

try:
    from archive_game_results import (
        LEGACY_SPREAD_SOURCE,
        SPREAD_SOURCE,
        align_results,
        calculate_errors,
        fetch_game_result,
        get_bucket_name,
        result_columns,
    )
    from runtime_utils import resolve_repo_path
except ModuleNotFoundError:
    from scripts.archive_game_results import (
        LEGACY_SPREAD_SOURCE,
        SPREAD_SOURCE,
        align_results,
        calculate_errors,
        fetch_game_result,
        get_bucket_name,
        result_columns,
    )
    from scripts.runtime_utils import resolve_repo_path

logger = logging.getLogger(__name__)


def fetch_archive_games(candidates, fetch, workers, pause):
    def fetch_one(game_id):
        try:
            return game_id, fetch(str(int(game_id)))
        except Exception:
            logger.exception('Could not fetch %s', game_id)
            return game_id, None
        finally:
            if pause:
                time.sleep(pause)

    with ThreadPoolExecutor(max_workers=workers) as executor:
        yield from executor.map(fetch_one, candidates)


def enrich(archive, fetch, since, limit=100, pause=0.25, *, repair=False, repair_spreads=False,
           game_ids=None, workers=1):
    """Return a copy with aligned CBBpy data and the number of changed rows."""
    archive = archive.copy()
    if 'closing_home_spread' not in archive:
        archive['closing_home_spread'] = float('nan')
    if 'closing_spread_source' not in archive:
        archive['closing_spread_source'] = ''
    archive['closing_spread_source'] = archive['closing_spread_source'].astype('string')
    dates = pd.to_datetime(archive['game_day'], format='mixed', errors='coerce')
    ids = pd.to_numeric(archive['game_id'], errors='coerce')
    eligible = (dates >= pd.Timestamp(since)) & ids.notna()
    if game_ids is not None:
        eligible &= ids.isin(game_ids)
    missing_lines = pd.to_numeric(archive['closing_home_spread'], errors='coerce').isna()
    if repair_spreads:
        eligible &= archive['closing_spread_source'].eq(LEGACY_SPREAD_SOURCE).fillna(False)
    elif not repair:
        eligible &= missing_lines
    candidates = ids[eligible].sort_index(ascending=False).drop_duplicates().head(limit)
    updated = 0
    for i, (game_id, metadata) in enumerate(fetch_archive_games(candidates, fetch, workers, pause), 1):
        try:
            if metadata is None or metadata.empty:
                continue
            if 'game_status' in metadata:
                final = metadata['game_status'].fillna('').str.lower().str.startswith('final')
                metadata = metadata.loc[final]
                if metadata.empty:
                    continue
            result = result_columns(metadata)
            result['game_id'] = result['game_id'].astype('Int64')
            rows = archive.loc[eligible & ids.eq(game_id)]
            teams = rows[['home_team', 'away_team']].assign(game_id=game_id)
            aligned = align_results(teams, result).set_axis(rows.index)
            changed = pd.Series(False, index=rows.index)

            if repair:
                scores = ['home_score', 'away_score']
                new_scores = aligned[scores]
                score_changes = new_scores.notna().all(axis=1) & new_scores.ne(rows[scores]).any(
                    axis=1
                )
                if score_changes.any():
                    corrected = new_scores.loc[score_changes].assign(
                        home_team_spread=rows.loc[score_changes, 'home_team_spread']
                    )
                    calculate_errors(corrected)
                    for column in [*scores, 'home_dff', 'home_error', 'home_error_abs']:
                        archive.loc[corrected.index, column] = corrected[column]
                    changed |= score_changes

            lines = aligned['closing_home_spread']
            source = rows['closing_spread_source'].fillna('')
            line_changes = lines.notna() & (
                missing_lines.loc[rows.index] | source.isin({LEGACY_SPREAD_SOURCE, SPREAD_SOURCE})
            ) & (lines.ne(rows['closing_home_spread']) | source.ne(SPREAD_SOURCE))
            if line_changes.any():
                archive.loc[lines.index[line_changes], 'closing_home_spread'] = lines[line_changes]
                archive.loc[lines.index[line_changes], 'closing_spread_source'] = SPREAD_SOURCE
                changed |= line_changes
            updated += int(changed.sum())
        except Exception:
            logger.exception('Could not backfill %s', game_id)
        finally:
            if i % 10 == 0:
                print(f'Checked {i} games, updated {updated} rows', flush=True)
    return archive, updated


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--since', required=True, type=lambda value: date.fromisoformat(
        value
    ).isoformat())
    parser.add_argument('--limit', type=int, default=100)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--repair', action='store_true',
                       help='Recheck completed scores and existing CBBpy spreads')
    modes.add_argument('--repair-spreads', action='store_true',
                       help='Upgrade legacy CBBpy spreads using ESPN closing lines')
    parser.add_argument('--game-id', type=int, action='append', help='Check only this ESPN game ID')
    parser.add_argument('--workers', type=int, default=1, help='Concurrent game summary requests')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.limit < 1:
        parser.error('--limit must be positive')
    if args.workers < 1:
        parser.error('--workers must be positive')
    load_dotenv(resolve_repo_path('.env'))
    client = boto3.client('s3')
    bucket = get_bucket_name()
    obj = client.get_object(Bucket=bucket, Key='archived_results.csv')
    original = obj['Body'].read()
    archive = pd.read_csv(io.BytesIO(original), float_precision='round_trip')
    enriched, count = enrich(archive, fetch_game_result, args.since, args.limit,
                             repair=args.repair, repair_spreads=args.repair_spreads,
                             game_ids=args.game_id, workers=args.workers)
    print(f'Updated {count} archive rows. Original predictions preserved.')
    if args.repair_spreads and count:
        before = pd.to_numeric(archive['closing_home_spread'], errors='coerce')
        after = pd.to_numeric(enriched['closing_home_spread'], errors='coerce')
        changed_lines = before.notna() & after.notna() & before.ne(after)
        print(f'Changed {int(changed_lines.sum())} spread values, '
              f'including {int((before * after < 0).sum())} sign reversals.')
    if not args.apply or not count:
        print('No S3 write.' if not args.apply else 'No changes to save.')
        return
    stamp = datetime.now(UTC).strftime('%Y%m%dT%H%M%S%fZ')
    backup = f'backups/archived_results/{stamp}.csv'
    client.put_object(Bucket=bucket, Key=backup, Body=original, ContentType='text/csv')
    client.put_object(
        Bucket=bucket, Key='archived_results.csv',
        Body=enriched.to_csv(index=False).encode('utf-8'), ContentType='text/csv',
        IfMatch=obj['ETag'],
    )
    print(f'Saved enriched archive. Original backup: s3://{bucket}/{backup}')


if __name__ == '__main__':
    main()
