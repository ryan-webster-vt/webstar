import math

import pandas as pd

from scripts.archive_game_results import closing_spread, result_columns
from scripts.backfill_closing_spreads import enrich


def metadata(**overrides):
    values = {'game_id': '1', 'home_score': 80, 'away_score': 70,
              'game_day': 'November 09, 2026', 'game_status': 'Final',
              'home_point_spread': '-7.5'}
    return pd.DataFrame([{**values, **overrides}])


def test_signed_spread_pickem_and_missing():
    assert closing_spread('-7.5') == -7.5
    assert closing_spread('+4') == 4
    assert closing_spread('PK') == 0
    assert closing_spread('0') == 0
    for value in [None, '', 'Unavailable', float('inf')]:
        assert math.isnan(closing_spread(value))


def test_missing_odds_and_unfinished_games_do_not_create_benchmarks():
    game = metadata().drop(columns='home_point_spread')
    assert pd.isna(result_columns(game)['closing_home_spread'].iloc[0])
    game = metadata()
    game['game_status'] = 'In Progress'
    assert pd.isna(result_columns(game)['closing_home_spread'].iloc[0])
    result = result_columns(metadata())
    assert result['closing_home_spread'].iloc[0] == -7.5
    assert 'unverified' in result['closing_spread_source'].iloc[0]


def test_backfill_preserves_predictions_and_existing_lines():
    archive = pd.DataFrame([
        {'game_id': 1, 'game_day': 'November 09, 2026', 'home_team_spread': -8.2,
         'closing_home_spread': float('nan'), 'home_score': 80},
        {'game_id': 2, 'game_day': 'November 09, 2026', 'home_team_spread': 3,
         'closing_home_spread': 2.5, 'home_score': 60},
        {'game_id': 3, 'game_day': 'March 07, 2026', 'home_team_spread': -4,
         'closing_home_spread': float('nan'), 'home_score': 77},
    ])
    calls = []

    def fetch(game_id):
        calls.append(game_id)
        return metadata()

    result, count = enrich(archive, fetch, '2026-11-01', pause=0)
    assert calls == ['1']
    assert count == 1
    assert result['closing_home_spread'].iloc[0] == -7.5
    assert result['closing_home_spread'].iloc[1] == 2.5
    assert pd.isna(result['closing_home_spread'].iloc[2])
    pd.testing.assert_frame_equal(
        result[archive.columns.drop('closing_home_spread')],
        archive.drop(columns='closing_home_spread'),
    )
    assert pd.isna(archive['closing_home_spread'].iloc[0])


def test_backfill_handles_a_missing_or_failed_game_without_dropping_rows():
    archive = pd.DataFrame([{'game_id': 1, 'game_day': 'November 09, 2026'}])

    def fetch(_):
        raise RuntimeError('Temporary failure')

    result, count = enrich(archive, fetch, '2026-11-01', pause=0)
    assert count == 0
    assert len(result) == 1
