"""Build complete rankings without fitting teams that have no D1 observations."""

import numpy as np
import pandas as pd


def build_rankings(off_df, def_df, records, preseason_eff, team_list, date):
    """Keep fitted ratings for observed teams and exact priors for unplayed teams.

    Fitted efficiencies are PPP; preseason efficiencies are points per 100 possessions.
    The returned table uses points per 100 possessions, as required by the website.
    """
    teams = pd.Index(team_list, name='Team')
    if not teams.is_unique or not preseason_eff.index.is_unique:
        raise ValueError('Canonical teams and preseason teams must be unique.')
    missing = sorted(set(teams) - set(preseason_eff.index))
    if missing:
        raise ValueError(f'Missing preseason priors for teams: {missing}')

    rankings = pd.DataFrame(index=teams)
    offense = off_df.set_index('Team')['AdjOffEff']
    defense = def_df.set_index('Team')['AdjDefEff']
    if not offense.index.is_unique or not defense.index.is_unique:
        raise ValueError('Fitted teams must be unique.')
    rankings['AdjOffEff'] = offense
    rankings['AdjDefEff'] = defense
    counts = records.reindex(index=teams, columns=['W', 'L'], fill_value=0).fillna(0)
    rankings[['W', 'L']] = counts.astype(int)
    unplayed = counts.sum(axis=1).eq(0)
    rankings.loc[unplayed, 'AdjOffEff'] = preseason_eff['adjoffeff'].reindex(
        teams[unplayed]
    ) / 100
    rankings.loc[unplayed, 'AdjDefEff'] = preseason_eff['adjdefeff'].reindex(
        teams[unplayed]
    ) / 100
    efficiencies = rankings[['AdjOffEff', 'AdjDefEff']]
    if not np.isfinite(efficiencies.to_numpy()).all() or (efficiencies <= 0).any().any():
        raise ValueError('Every played team must have finite, positive fitted efficiencies.')

    rankings['Total'] = rankings['AdjOffEff'] - rankings['AdjDefEff']
    rankings = rankings.reset_index().sort_values(['Total', 'Team'], ascending=[False, True])
    rankings['Rank'] = range(1, len(rankings) + 1)
    rankings['Date'] = date
    cols = ['Total', 'AdjOffEff', 'AdjDefEff']
    rankings[cols] = (rankings[cols] * 100).round(2)
    return rankings[['Rank', 'Team', 'Total', 'W', 'L', 'AdjOffEff', 'AdjDefEff', 'Date']]
