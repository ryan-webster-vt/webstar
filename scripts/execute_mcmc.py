import io
import json
import os
from datetime import datetime
from zoneinfo import ZoneInfo

import arviz as az
import boto3
import numpy as np
import pandas as pd
import pymc as pm

try:
    from runtime_utils import resolve_repo_path
except ModuleNotFoundError:
    from scripts.runtime_utils import resolve_repo_path

from utils.clean_names import normalize_team_name


def main():
    # Load full season data from S3
    bucket = os.getenv("WEBSTAR_S3_BUCKET", "webstar-bucket")
    s3 = boto3.client('s3')

    year = 2027
    obj_master_df = s3.get_object(Bucket=bucket, Key=f'master_df_{year}.csv')
    df = pd.read_csv(io.BytesIO(obj_master_df['Body'].read()))

    obj_preseason = s3.get_object(Bucket=bucket, Key=f'preseason_prior_{year}.csv')
    df_preseason = pd.read_csv(io.BytesIO(obj_preseason['Body'].read()))

    # Load canonical team list from JSON
    with open(resolve_repo_path('data', 'ncaa_teams.json'), 'r') as f:
        team_list = json.load(f)

    df['team'] = df['team'].apply(normalize_team_name)
    df['opp_team'] = df['opp_team'].apply(normalize_team_name)

    df = df[df['team'].isin(team_list)]
    df = df[df['opp_team'].isin(team_list)]

    # Create Win/Loss table
    df['result'] = np.where(df['team_pts'] > df['opp_pts'], 'W', 'L')
    records = (
        df.groupby('team')['result']
        .value_counts()
        .unstack(fill_value=0)
    )
    df = df.merge(records, on = 'team')

    # Encode categorical variables as indices
    teams = df['team'].unique()
    team_idx = df['team'].apply(lambda x: np.where(teams == x)[0][0])
    opponents = df['opp_team'].unique()
    opp_idx = df['opp_team'].apply(lambda x: np.where(opponents == x)[0][0])

    conditions = [
        df['home'] == True,
        df['away'] == True,
        df['neutral'] == True
    ]

    choices = [1, -1, 0]

    df['location'] = np.select(conditions, choices, default=0)

    # Align fixed preseason ratings with the offense and defense model indices.
    df_preseason = df_preseason.copy()
    df_preseason['team'] = df_preseason['team'].apply(normalize_team_name)
    preseason = df_preseason.set_index('team', verify_integrity=True)
    preseason_eff = preseason[['adjoffeff', 'adjdefeff']].apply(pd.to_numeric)
    if not np.isfinite(preseason_eff.to_numpy()).all() or (preseason_eff <= 0).any().any():
        raise ValueError('Preseason efficiencies must be finite, positive numbers.')

    missing_teams = sorted((set(teams) | set(opponents)) - set(preseason.index))
    if missing_teams:
        raise ValueError(f'Missing preseason priors for teams: {missing_teams}')

    # Estimate league-average PPP from all preseason teams, including those without games.
    preseason_mu = preseason_eff.to_numpy().mean() / 100
    off_prior_mean = (
        preseason_eff['adjoffeff'].reindex(teams).to_numpy() / 100 - preseason_mu
    )
    def_prior_mean = (
        preseason_mu - preseason_eff['adjdefeff'].reindex(opponents).to_numpy() / 100
    )

    with pm.Model():
        
        # League average PPP
        mu = pm.Normal('mu', mu=preseason_mu, sigma=0.5)
        
        # Team random effects (offense)
        # Prior uncertainty scale: 0.05 PPP (5 points per 100 possessions).
        sigma_team = pm.HalfNormal('sigma_team', sigma=0.05)
        team_off_raw = pm.Normal('team_off_raw', mu=0, sigma=1, shape=len(teams))
        team_off = pm.Deterministic(
            'team_off', off_prior_mean + sigma_team * team_off_raw
        )
        
        # Opponent random effects (defense)
        sigma_opp = pm.HalfNormal('sigma_opp', sigma=0.05)
        opp_def_raw = pm.Normal('opp_def_raw', mu=0, sigma=1, shape=len(opponents))
        opp_def = pm.Deterministic(
            'opp_def', def_prior_mean + sigma_opp * opp_def_raw
        )
        
        # Home-court effect
        beta_home = pm.Normal('beta_home', mu=0, sigma=0.02)
        
        # Expected PPP for each game
        ppp_hat = (
            mu
            + team_off[team_idx]             # offense of team
            - opp_def[opp_idx]               # defense of opponent
            + beta_home * df['location']         # home-court
        )
        
        # Likelihood
        sigma = pm.HalfNormal('sigma', sigma=0.1)
        pm.Normal('y', mu=ppp_hat, sigma=sigma, observed=df['ppp_off_team'])
        
        # Sample posterior
        trace = pm.sample(2000, tune=500, target_accept=0.9, progressbar=True)

    # Examine results
    az.summary(trace, var_names=["mu", "team_off", "opp_def", "beta_home"])

    teams = df['team'].unique()
    team_idx_map = {team: i for i, team in enumerate(teams)}

    opponents = df['opp_team'].unique()
    opp_idx_map = {opp: i for i, opp in enumerate(opponents)}

    adj_off_eff = {}
    for team, i in team_idx_map.items():
        off_samples = trace.posterior['team_off'].sel(team_off_dim_0=i)
        adj_off_eff[team] = (trace.posterior['mu'].mean().item() + off_samples.mean().item())

    adj_def_eff = {}
    for opp, i in opp_idx_map.items():
        def_samples = trace.posterior['opp_def'].sel(opp_def_dim_0=i)
        adj_def_eff[opp] = (trace.posterior['mu'].mean().item() - def_samples.mean().item())

    off_df = pd.DataFrame({
        'Team': list(adj_off_eff.keys()),
        'AdjOffEff': list(adj_off_eff.values())
    })

    def_df = pd.DataFrame({
        'Team': list(adj_def_eff.keys()),
        'AdjDefEff': list(adj_def_eff.values())
    })

    rankings = off_df.merge(def_df, on="Team", how="left")
    rankings = rankings.merge(records, left_on='Team', right_on='team')

    # Add Rank
    rankings['Total'] = rankings['AdjOffEff'] - rankings['AdjDefEff']
    rankings = rankings.sort_values('Total', ascending=False)
    rankings['Rank'] = range(1, len(rankings) + 1)

    # Add Date
    eastern = ZoneInfo("America/New_York")
    rankings['Date'] = datetime.now(tz=eastern).date()

    print(rankings)

    rankings = rankings[['Rank', 'Team', 'Total', 'W', 'L', 'AdjOffEff', 'AdjDefEff', 'Date']]
    rankings[['Total', 'AdjOffEff', 'AdjDefEff']] = (rankings[['Total', 'AdjOffEff', 'AdjDefEff']] * 100).round(2)

    # Concat to current rankings
    obj = s3.get_object(Bucket=bucket, Key='current_rankings.csv')
    current_rankings = pd.read_csv(io.BytesIO(obj['Body'].read()))
    final_rankings = pd.concat([current_rankings, rankings], ignore_index = True)
    final_rankings['Date'] = pd.to_datetime(final_rankings['Date'], format='mixed').dt.date
    final_rankings = final_rankings.drop_duplicates(subset=['Team', 'Date'], keep='last')

    # Save data onto S3
    csv_buffer = io.StringIO()
    final_rankings.to_csv(csv_buffer, index=False)
    s3.put_object(
        Bucket=bucket,
        Key='current_rankings.csv',
        Body=csv_buffer.getvalue()
    )

if __name__ == "__main__":
    main()
