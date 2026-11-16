import pandas as pd
import pytest

from scripts.rankings_output import build_rankings


def inputs():
    off = pd.DataFrame({'Team': ['Played'], 'AdjOffEff': [1.15]})
    defense = pd.DataFrame({'Team': ['Played'], 'AdjDefEff': [1.02]})
    records = pd.DataFrame({'W': [2], 'L': [1]}, index=['Played'])
    priors = pd.DataFrame({'adjoffeff': [110., 125.], 'adjdefeff': [105., 100.]},
                          index=['Played', 'Unplayed'])
    return off, defense, records, priors


def test_unplayed_teams_keep_exact_priors_and_rank_alongside_fitted_teams():
    result = build_rankings(*inputs(), ['Played', 'Unplayed'], '2026-11-15')
    assert list(result.Team) == ['Unplayed', 'Played']
    assert list(result.Rank) == [1, 2]
    assert list(result.Total) == [25., 13.]
    assert list(result.W) == [0, 2]
    assert list(result.L) == [0, 1]
    assert list(result.AdjOffEff) == [125., 115.]
    assert list(result.AdjDefEff) == [100., 102.]
    assert list(result.Date) == ['2026-11-15'] * 2


def test_unplayed_team_is_included_when_record_has_no_loss_column():
    off, defense, records, priors = inputs()
    result = build_rankings(off, defense, records.drop(columns='L'), priors,
                            ['Played', 'Unplayed'], '2026-11-15')
    assert list(result.L) == [0, 0]


def test_missing_fit_for_played_team_is_an_error_not_a_prior_fallback():
    off, defense, records, priors = inputs()
    with pytest.raises(ValueError, match='fitted efficiencies'):
        build_rankings(off.iloc[:0], defense, records, priors,
                       ['Played', 'Unplayed'], '2026-11-15')


def test_missing_preseason_team_fails_before_producing_partial_rankings():
    with pytest.raises(ValueError, match='Missing preseason priors'):
        build_rankings(*inputs(), ['Played', 'Unknown'], '2026-11-15')


def test_no_games_yet_produces_complete_preseason_rankings():
    off, defense, records, priors = inputs()
    result = build_rankings(off.iloc[:0], defense.iloc[:0], records.iloc[:0], priors,
                            ['Played', 'Unplayed'], '2026-11-15')
    assert list(result.Total) == [25., 5.]
    assert result[['W', 'L']].to_numpy().sum() == 0
