import html
import http.cookiejar
import json
import re
import urllib.parse
import urllib.request
from datetime import date

import numpy as np
import pandas as pd
from scipy.stats import norm

try:
    from runtime_utils import resolve_repo_path
except ModuleNotFoundError:
    from scripts.runtime_utils import resolve_repo_path

from utils.clean_names import normalize_team_name

TORVIK_URL = "https://www.barttorvik.com/trankpre.php?&conlimit="
VT_SCHEDULE_URL = "https://hokiesports.com/sports/mens-basketball/schedule"
VT_TEAM = "Virginia Tech"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

MONTH_ABBRS = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

TORVIK_NAME_ALIASES = {
    "Arkansas Pine Bluff": "Arkansas-Pine Bluff",
    "Bethune Cookman": "Bethune-Cookman",
    "Connecticut": "UConn",
    "Coppin St.": "Coppin State",
    "Florida St.": "Florida State",
    "Gardner Webb": "Gardner-Webb",
    "Illinois Chicago": "UIC",
    "IU Indy": "IU Indianapolis",
    "LIU": "Long Island University",
    "Loyola MD": "Loyola Maryland",
    "Miami FL": "Miami",
    "Mississippi": "Ole Miss",
    "N.C. State": "NC State",
    "Nebraska Omaha": "Omaha",
    "Oklahoma St.": "Oklahoma State",
    "Southeastern Louisiana": "SE Louisiana",
    "Tennessee Martin": "UT Martin",
    "Texas A&M Corpus Chris": "Texas A&M-Corpus Christi",
    "UMKC": "Kansas City",
}

HOKIESPORTS_NAME_ALIASES = {
    "Cal": "California",
    "Pitt": "Pittsburgh",
}

OUTPUT_COLUMNS = [
    "date", "opponent", "location", "venue", "vt_home", "is_neutral",
    "opp_adjoe", "opp_adjde", "opp_net",
    "vt_adjoe", "vt_adjde", "vt_net",
    "vt_win_prob", "vt_margin", "vt_spread", "vt_spread_display",
]

LDJSON_SCRIPT_PAT = re.compile(
    r'<script type="application/ld\+json"[^>]*>(.*?)</script>', re.DOTALL
)
VT_GAME_NAME_PAT = re.compile(rf"^{VT_TEAM} (?:vs\.|at) (.+)$")

TORVIK_ROW_PAT = re.compile(
    r"<td class='teamname'><a href=\"rostercast\.php\?team=[^\"]+\"[^>]*>([^<]+)</a></td>\s*"
    r"<td class='mobileout'[^>]*>.*?</td>\s*"
    r"<td[^>]*>([\d.]+)<span[^>]*>.*?</td>\s*"
    r"<td[^>]*>([\d.]+)<span[^>]*>.*?</td>",
    re.DOTALL,
)

CARD_START_PAT = re.compile(r'<div class="schedule-event-block(?:\s[^"]*)?"')
CARD_DATE_PAT = re.compile(
    r'schedule-event-date__time">\s*<time>[^<]+</time>\s*<time>([^<]+)</time>'
)
CARD_OPPONENT_PAT = re.compile(
    r"schedule-default-team__opponent-name[^>]*>\s*(?:<!---->)?\s*([^<]+?)\s*</strong>"
)
CARD_VENUE_PAT = re.compile(r"schedule-event-block__location-venue[^>]*>([^<]+)<")


def build_opener():
    cookie_jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(cookie_jar)
    )
    opener.addheaders = [("User-Agent", USER_AGENT)]
    return opener


def fetch_page(opener, url):
    response = opener.open(url, timeout=60)
    return response.read().decode("utf-8", errors="replace")


def fetch_torvik_page(opener):
    opener.open(TORVIK_URL, timeout=60).read()
    data = urllib.parse.urlencode({"js_test_submitted": "1"}).encode()
    request = urllib.request.Request(TORVIK_URL, data=data)
    page = opener.open(request, timeout=60).read().decode("utf-8", errors="replace")
    if "class='teamname'" not in page:
        raise RuntimeError("Failed the barttorvik.com browser check")
    return page


def canonicalize_torvik_name(name, canonical_teams):
    if name in canonical_teams:
        return name
    alias = TORVIK_NAME_ALIASES.get(name)
    if alias is not None and alias in canonical_teams:
        return alias
    expanded = name.replace(" St.", " State")
    if expanded in canonical_teams:
        return expanded
    return None


def fetch_torvik_rankings(opener):
    page = fetch_torvik_page(opener)
    rows = TORVIK_ROW_PAT.findall(page)
    if len(rows) < 300:
        raise RuntimeError(
            f"Only parsed {len(rows)} teams from barttorvik.com; expected the full DI table"
        )

    with open(resolve_repo_path("data", "ncaa_teams.json"), encoding="utf-8") as f:
        canonical_teams = set(json.load(f))

    rankings = pd.DataFrame(rows, columns=["torvik_name", "adjoe", "adjde"])
    rankings["adjoe"] = rankings["adjoe"].astype(float)
    rankings["adjde"] = rankings["adjde"].astype(float)
    rankings["team"] = rankings["torvik_name"].map(
        lambda name: canonicalize_torvik_name(name, canonical_teams)
    )
    rankings = rankings.dropna(subset=["team"])

    duplicated = rankings.loc[rankings["team"].duplicated(), "team"].unique()
    if len(duplicated) > 0:
        raise RuntimeError(
            "Multiple Torvik teams mapped to: " + ", ".join(map(str, duplicated))
        )

    print(f"Retrieved Torvik metrics for {len(rankings)} teams")
    return rankings


def parse_ldjson_events(page):
    events = []
    for match in LDJSON_SCRIPT_PAT.finditer(page):
        try:
            data = json.loads(match.group(1))
        except json.JSONDecodeError:
            continue
        graph = data.get("@graph", []) if isinstance(data, dict) else []
        events.extend(
            node for node in graph if isinstance(node, dict) and node.get("@type") == "Event"
        )

    games = []
    unparsed = []
    for event in events:
        name = event.get("name", "")
        name_match = VT_GAME_NAME_PAT.match(name)
        if not name_match:
            unparsed.append(name)
            continue
        event_schedule = event.get("eventSchedule") or {}
        date = event_schedule.get("startDate") or str(event.get("startDate", ""))[:10]
        games.append(
            {
                "date": date,
                "opponent": html.unescape(name_match.group(1)),
                "location": (event.get("location") or {}).get("name", ""),
            }
        )

    if unparsed:
        raise RuntimeError("Could not parse schedule events: " + ", ".join(unparsed))
    if not games:
        raise RuntimeError("No schedule events found on the hokiesports schedule page")
    return games


def parse_card_venue_labels(page):
    starts = [match.start() for match in CARD_START_PAT.finditer(page)]
    labels = {}
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else len(page)
        chunk = page[start:end]
        date_match = CARD_DATE_PAT.search(chunk)
        opponent_match = CARD_OPPONENT_PAT.search(chunk)
        venue_match = CARD_VENUE_PAT.search(chunk)
        if not (date_match and opponent_match and venue_match):
            continue
        key = (
            date_match.group(1).strip(),
            html.unescape(opponent_match.group(1)).strip(),
        )
        labels.setdefault(key, venue_match.group(1).strip().lower())
    return labels


def fetch_vt_schedule(opener):
    page = fetch_page(opener, VT_SCHEDULE_URL)
    games = parse_ldjson_events(page)
    venue_labels = parse_card_venue_labels(page)

    schedule = []
    unmatched = []
    for game in games:
        try:
            game_date = date.fromisoformat(game["date"])
        except ValueError:
            unmatched.append(game["date"])
            continue
        key = (f"{MONTH_ABBRS[game_date.month - 1]} {game_date.day}", game["opponent"])
        venue = venue_labels.get(key)
        if venue is None:
            unmatched.append(f"{key[0]} vs {key[1]}")
            continue
        if venue not in ("home", "away", "neutral"):
            raise RuntimeError(f"Unknown venue label '{venue}' for {key[0]} vs {key[1]}")
        opponent = normalize_team_name(game["opponent"])
        schedule.append(
            {
                "date": game["date"],
                "opponent": HOKIESPORTS_NAME_ALIASES.get(opponent, opponent),
                "location": game["location"],
                "venue": venue,
            }
        )

    if unmatched:
        raise RuntimeError(
            "Could not match schedule cards for: " + ", ".join(unmatched)
        )

    print(f"Retrieved Virginia Tech schedule with {len(schedule)} games")
    return pd.DataFrame(schedule)


def home_team_spread(home, away, neutral):
    spread = (home - away) * 0.679
    spread = spread + (~neutral) * 2.9
    return spread


def home_team_wp(home_spread):
    home_wp = 1 - norm.cdf(0, loc=home_spread, scale=10)
    return home_wp


def calculate_spreads_wp(schedule, rankings):
    vt_row = rankings.loc[rankings["team"] == VT_TEAM]
    if vt_row.empty:
        raise RuntimeError("Virginia Tech not found in Torvik rankings")
    vt_adjoe = float(vt_row["adjoe"].iloc[0])
    vt_adjde = float(vt_row["adjde"].iloc[0])
    vt_net = round(vt_adjoe - vt_adjde, 2)

    merged = schedule.merge(
        rankings[["team", "adjoe", "adjde"]],
        left_on="opponent",
        right_on="team",
        how="left",
        validate="many_to_one",
    )
    if len(merged) != len(schedule):
        raise RuntimeError("Merging Torvik metrics onto the schedule changed the row count")

    missing = merged.loc[merged["adjoe"].isna(), "opponent"].tolist()
    if missing:
        raise RuntimeError("No Torvik metrics for: " + ", ".join(missing))

    merged = merged.rename(columns={"adjoe": "opp_adjoe", "adjde": "opp_adjde"})
    merged["opp_net"] = (merged["opp_adjoe"] - merged["opp_adjde"]).round(2)

    merged["vt_home"] = merged["venue"] == "home"
    merged["is_neutral"] = merged["venue"] == "neutral"

    home_rating = np.where(merged["vt_home"], vt_net, merged["opp_net"])
    away_rating = np.where(merged["vt_home"], merged["opp_net"], vt_net)

    spread = home_team_spread(home_rating, away_rating, merged["is_neutral"])
    home_wp = home_team_wp(spread)

    merged["vt_win_prob"] = np.where(merged["vt_home"], home_wp, 1 - home_wp)
    merged["vt_margin"] = np.where(merged["vt_home"], spread, -spread)

    merged["vt_adjoe"] = vt_adjoe
    merged["vt_adjde"] = vt_adjde
    merged["vt_net"] = vt_net

    merged["vt_win_prob"] = (merged["vt_win_prob"] * 100).round(2)
    merged["vt_margin"] = merged["vt_margin"].round(1)
    merged["vt_spread"] = (merged["vt_margin"] * -1).round(1)
    merged["vt_spread_display"] = (
        f"{VT_TEAM} "
        + np.where(
            merged["vt_spread"] > 0,
            "+" + merged["vt_spread"].astype(str),
            merged["vt_spread"].astype(str),
        )
    )

    merged = merged.sort_values("date").reset_index(drop=True)
    return merged[OUTPUT_COLUMNS]


def print_win_summary(results):
    games = len(results)
    win_prob = results["vt_win_prob"] / 100
    expected_wins = win_prob.sum()
    expected_losses = games - expected_wins

    dates = pd.to_datetime(results["date"])
    years = sorted(dates.dt.year.unique())
    season = f"{years[0]}-{str(years[-1])[-2:]}" if len(years) > 1 else str(years[0])

    print("=" * 62)
    print(f"{VT_TEAM} {season} WIN PROJECTIONS (barttorvik.com preseason ratings)")
    print("=" * 62)
    print(f"Games:            {games}")
    print(f"Expected record:  {expected_wins:.1f} - {expected_losses:.1f}")
    print(f"Expected win pct: {expected_wins / games:.3f}")
    print()
    print("By venue:")
    for venue in ("home", "away", "neutral"):
        subset = results.loc[results["venue"] == venue]
        venue_wins = (subset["vt_win_prob"] / 100).sum()
        print(f"  {venue:8s} {len(subset):3d} games   {venue_wins:5.1f} expected wins")
    print()
    print("By win probability:")
    bands = [
        (">= 80% (near locks)", win_prob >= 0.8),
        ("60-79% (favorites)", (win_prob >= 0.6) & (win_prob < 0.8)),
        ("40-59% (coin flips)", (win_prob >= 0.4) & (win_prob < 0.6)),
        ("20-39% (underdogs)", (win_prob >= 0.2) & (win_prob < 0.4)),
        ("<  20% (long shots)", win_prob < 0.2),
    ]
    for label, mask in bands:
        print(f"  {label:22s} {int(mask.sum()):3d} games")
    print()
    easiest = results.loc[results["vt_win_prob"].idxmax()]
    toughest = results.loc[results["vt_win_prob"].idxmin()]
    print(
        f"Easiest game:  {easiest['opponent']} ({easiest['date']}, {easiest['venue']})"
        f" - {easiest['vt_win_prob']:.1f}%"
    )
    print(
        f"Toughest game: {toughest['opponent']} ({toughest['date']}, {toughest['venue']})"
        f" - {toughest['vt_win_prob']:.1f}%"
    )


def main():
    opener = build_opener()
    rankings = fetch_torvik_rankings(opener)
    schedule = fetch_vt_schedule(opener)
    results = calculate_spreads_wp(schedule, rankings)

    output_path = resolve_repo_path("data", "vt_win_prob.csv")
    results.to_csv(output_path, index=False)
    print(f"Saved {len(results)} games to {output_path}")
    print()
    print(results.to_string(index=False))
    print()
    print_win_summary(results)


if __name__ == "__main__":
    main()