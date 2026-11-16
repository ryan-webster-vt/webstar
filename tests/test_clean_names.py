import pandas as pd
import pytest

from utils.clean_names import normalize_team_name


@pytest.mark.parametrize(('raw', 'canonical'), [
    ('St. Thomas Tommies', 'St. Thomas-Minnesota'),
    ('St. Thomas-Minnesota Tommies', 'St. Thomas-Minnesota'),
    ('St. Thomas', 'St. Thomas-Minnesota'),
    ('LSU New Orleans Privateers', 'New Orleans'),
    ('New Orleans Privateers', 'New Orleans'),
    ('LSU New Orleans', 'New Orleans'),
])
def test_scraped_and_prior_aliases_resolve_to_same_team(raw, canonical):
    assert normalize_team_name(raw) == canonical
    assert normalize_team_name(normalize_team_name(raw)) == canonical


def test_d1_filter_retains_both_game_rows_without_admitting_non_d1_names():
    teams = {'St. Thomas-Minnesota', 'Presbyterian', 'New Orleans', 'LSU'}
    games = pd.DataFrame([
        ('St. Thomas Tommies', 'Presbyterian Blue Hose'),
        ('Presbyterian Blue Hose', 'St. Thomas Tommies'),
        ('LSU New Orleans Privateers', 'LSU Tigers'),
        ('LSU Tigers', 'LSU New Orleans Privateers'),
        ('St. Thomas Tommies', 'Macalester Scots'),
        ('Loyola New Orleans Wolfpack', 'LSU New Orleans Privateers'),
        ('Thomas College Terriers', 'LSU Tigers'),
    ], columns=['team', 'opp_team'])
    games['team'] = games['team'].map(normalize_team_name)
    games['opp_team'] = games['opp_team'].map(normalize_team_name)
    eligible = games[games.team.isin(teams) & games.opp_team.isin(teams)]
    assert len(eligible) == 4
    assert eligible.groupby('team').size().to_dict() == dict.fromkeys(sorted(teams), 1)
