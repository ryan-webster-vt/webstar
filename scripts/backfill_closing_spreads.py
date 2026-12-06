"""Enrich existing archive rows with CBBpy spreads; never recalculate predictions.

Defaults to a dry run. --apply saves an S3 backup and conditionally writes the
enriched archive only if the source object has not changed during scraping.
"""

import argparse
import io
import logging
import time
from datetime import UTC, date, datetime

import boto3
import cbbpy.mens_scraper as scraper
import pandas as pd
from dotenv import load_dotenv

try:
    from archive_game_results import get_bucket_name, result_columns
    from runtime_utils import resolve_repo_path
except ModuleNotFoundError:
    from scripts.archive_game_results import get_bucket_name, result_columns
    from scripts.runtime_utils import resolve_repo_path


def enrich(archive, fetch, since, limit=100, pause=0.25):
    """Fill missing benchmark columns only; return a copy and update count."""
    archive = archive.copy()
    if 'closing_home_spread' not in archive:
        archive['closing_home_spread'] = float('nan')
    if 'closing_spread_source' not in archive:
        archive['closing_spread_source'] = ''
    dates = pd.to_datetime(archive['game_day'], format='mixed', errors='coerce')
    candidates = archive.loc[
        (dates >= pd.Timestamp(since))
        & pd.to_numeric(archive['closing_home_spread'], errors='coerce').isna()
        & pd.to_numeric(archive['game_id'], errors='coerce').notna()
    ].sort_index(ascending=False)
    updated = 0
    ids = pd.to_numeric(archive['game_id'], errors='coerce')
    for i, game_id in enumerate(candidates['game_id'].drop_duplicates().head(limit), 1):
        try:
            metadata = fetch(str(int(float(game_id))))
            if metadata.empty:
                continue
            result = result_columns(metadata)
            if float(result['game_id'].iloc[0]) != float(game_id):
                raise ValueError('CBBpy returned a different game ID')
            line = result['closing_home_spread'].iloc[0]
            if pd.isna(line):
                continue
            # Match by ESPN ID, not team-name strings or a potentially shifted date.
            mask = (ids == float(game_id)) & pd.to_numeric(
                archive['closing_home_spread'], errors='coerce'
            ).isna()
            archive.loc[mask, 'closing_home_spread'] = line
            archive.loc[mask, 'closing_spread_source'] = result['closing_spread_source'].iloc[0]
            updated += int(mask.sum())
        except Exception:
            logging.exception('Could not backfill %s', game_id)
        finally:
            if i % 10 == 0:
                print(f'Checked {i} games; filled {updated} rows', flush=True)
            if pause:
                time.sleep(pause)
    return archive, updated


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--since', required=True, type=lambda value: date.fromisoformat(
        value
    ).isoformat())
    parser.add_argument('--limit', type=int, default=100)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.limit < 1:
        parser.error('--limit must be positive')
    load_dotenv(resolve_repo_path('.env'))
    client = boto3.client('s3')
    bucket = get_bucket_name()
    obj = client.get_object(Bucket=bucket, Key='archived_results.csv')
    original = obj['Body'].read()
    archive = pd.read_csv(io.BytesIO(original))
    enriched, count = enrich(archive, scraper.get_game_info, args.since, args.limit)
    print(f'Filled {count} missing closing spreads; original predictions and scores preserved.')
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
