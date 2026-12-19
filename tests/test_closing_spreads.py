import math

import pandas as pd
import pytest

from scripts.archive_game_results import (
    LEGACY_SPREAD_SOURCE,
    SPREAD_SOURCE,
    align_results,
    closing_spread,
    espn_home_closing_spread,
    result_columns,
)
from scripts.backfill_closing_spreads import enrich


def metadata(**overrides):
    values = {'game_id': '1', 'home_score': 80, 'away_score': 70,
              'game_day': 'November 09, 2026', 'game_status': 'Final',
              'home_team': 'Houston Cougars', 'away_team': 'California Golden Bears',
              'espn_closing_home_spread': '-7.5'}
    return pd.DataFrame([{**values, **overrides}])


def test_signed_spread_pickem_and_missing():
    assert closing_spread('-7.5') == -7.5
    assert closing_spread('+4') == 4
    assert closing_spread('PK') == 0
    assert closing_spread('0') == 0
    for value in [None, '', 'Unavailable', float('inf')]:
        assert math.isnan(closing_spread(value))


def test_missing_odds_and_unfinished_games_do_not_create_benchmarks():
    game = metadata(home_point_spread='-7.5').drop(columns='espn_closing_home_spread')
    assert pd.isna(result_columns(game)['closing_home_spread'].iloc[0])
    game = metadata(game_status='In Progress')
    assert pd.isna(result_columns(game)['closing_home_spread'].iloc[0])
    result = result_columns(metadata())
    assert result['closing_home_spread'].iloc[0] == -7.5
    assert result['closing_spread_source'].iloc[0] == SPREAD_SOURCE


def test_espn_uses_signed_closing_line_for_illinois_state_at_eastern_illinois():
    summary = {
        'header': {'competitions': [{'competitors': [
            {'homeAway': 'home', 'id': '2197'}, {'homeAway': 'away', 'id': '2287'},
        ]}]},
        'pickcenter': [{
            'spread': 18.5,
            'homeTeamOdds': {'teamId': '2197', 'favorite': False},
            'awayTeamOdds': {'teamId': '2287', 'favorite': True},
            'pointSpread': {
                'home': {'close': {'line': '+18.5'}},
                'away': {'close': {'line': '-18.5'}},
            },
        }],
    }
    assert espn_home_closing_spread(summary) == 18.5
    pickcenter = summary['pickcenter'][0]
    pickcenter['pointSpread']['home'] = {'open': {'line': '+16.5'}}
    assert espn_home_closing_spread(summary) == 18.5
    pickcenter['pointSpread']['away']['close']['line'] = 'PK'
    assert espn_home_closing_spread(summary) == 0
    pickcenter['pointSpread']['home']['close'] = {'line': '+18.5'}
    assert math.isnan(espn_home_closing_spread(summary))


def test_backfill_preserves_predictions_and_existing_lines():
    archive = pd.DataFrame([
        {'game_id': 1, 'game_day': 'November 09, 2026', 'home_team_spread': -8.2,
         'home_team': 'Houston', 'away_team': 'California',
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


def test_repair_aligns_houston_california_scores_and_spread_to_pregame_teams():
    game_id = 401918053
    archive = pd.DataFrame([{
        'game_id': float(game_id), 'game_day': 'November 08, 2026',
        'home_team': 'California', 'away_team': 'Houston', 'is_neutral': True,
        'home_team_spread': 17.5, 'home_team_wp': 4.03,
        'home_score': 86, 'away_score': 68, 'closing_home_spread': -19.5,
        'closing_spread_source': SPREAD_SOURCE, 'home_dff': 18,
        'home_error': 35.5, 'home_error_abs': 35.5,
    }])

    def fetch(game_id):
        return metadata(game_id=game_id, home_score=86, away_score=68,
                        espn_closing_home_spread='-19.5')

    result, count = enrich(archive, fetch, '2026-11-01', pause=0, repair=True)
    assert count == 1
    assert result.iloc[0].to_dict() == {
        **archive.iloc[0].to_dict(), 'home_score': 68, 'away_score': 86,
        'closing_home_spread': 19.5, 'home_dff': -18, 'home_error': -0.5,
        'home_error_abs': 0.5,
    }
    assert enrich(result, fetch, '2026-11-01', pause=0, repair=True)[1] == 0


def test_alignment_rejects_a_different_matchup_for_the_same_game_id():
    schedule = pd.DataFrame([{'game_id': '1', 'home_team': 'Houston', 'away_team': 'Rice'}])
    with pytest.raises(ValueError, match='did not match the scheduled teams'):
        align_results(schedule, result_columns(metadata()))
    assert align_results(schedule, result_columns(metadata()), skip_team_changes=True).empty


def test_spread_only_repair_preserves_scores_predictions_and_other_sources():
    row = {'game_id': 1, 'game_day': 'November 09, 2026', 'home_team': 'Houston',
           'away_team': 'California', 'home_score': 81, 'away_score': 69,
           'home_team_spread': 7.5, 'closing_home_spread': 7.5,
           'closing_spread_source': LEGACY_SPREAD_SOURCE}
    archive = pd.DataFrame([row, {**row, 'game_id': 2, 'closing_spread_source': 'FanDuel'}])
    result, count = enrich(archive, lambda _: metadata(), '2026-11-01', pause=0,
                           repair_spreads=True)
    assert count == 1
    assert result.iloc[0].to_dict() == {
        **row, 'closing_home_spread': -7.5, 'closing_spread_source': SPREAD_SOURCE,
    }
    assert result.iloc[1].to_dict() == archive.iloc[1].to_dict()
    assert enrich(result, lambda _: metadata(), '2026-11-01', pause=0, repair_spreads=True)[1] == 0


def test_backfill_handles_a_missing_or_failed_game_without_dropping_rows():
    archive = pd.DataFrame([{'game_id': 1, 'game_day': 'November 09, 2026'}])

    def fetch(_):
        raise RuntimeError('Temporary failure')

    result, count = enrich(archive, fetch, '2026-11-01', pause=0)
    assert count == 0
    assert len(result) == 1
