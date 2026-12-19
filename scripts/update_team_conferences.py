"""Build the static men's basketball conference and logo lookup for Today's Games."""

import argparse
import json
from urllib.parse import urlsplit
from urllib.request import urlopen

try:
    from runtime_utils import resolve_repo_path
except ImportError:
    from scripts.runtime_utils import resolve_repo_path

from utils.clean_names import normalize_team_name

STANDINGS_URL = "https://site.api.espn.com/apis/v2/sports/basketball/mens-college-basketball/standings"


def team_logo(team, variant):
    for logo in team.get("logos", []):
        href = logo.get("href", "")
        url = urlsplit(href)
        if (
            variant in logo.get("rel", [])
            and url.scheme == "https"
            and url.netloc == "a.espncdn.com"
            and url.path.startswith("/i/teamlogos/ncaa/")
        ):
            return href
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("season", type=int, help="Season end year, e.g. 2027 for 2026–27")
    season = parser.parse_args().season

    canonical = set(json.loads(resolve_repo_path("data/ncaa_teams.json").read_text(encoding="utf-8")))
    with urlopen(f"{STANDINGS_URL}?season={season}", timeout=30) as response:
        standings = json.load(response)

    conferences = {}
    logos = {}
    dark_logos = {}
    unmatched = []
    for conference in standings["children"]:
        for entry in conference["standings"]["entries"]:
            team = entry["team"]
            names = (
                normalize_team_name(team[field])
                for field in ("displayName", "location", "shortDisplayName")
                if team.get(field)
            )
            name = next((name for name in names if name in canonical), None)
            if name is None:
                unmatched.append(team["displayName"])
                continue
            if name in conferences and conferences[name] != conference["name"]:
                raise ValueError(f"Conflicting conference assignments for {name}")
            conferences[name] = conference["name"]
            logo = team_logo(team, "default")
            if logo:
                logos[name] = logo
            dark_logo = team_logo(team, "dark")
            if dark_logo:
                dark_logos[name] = dark_logo

    if standings["season"]["year"] != season or not conferences:
        raise ValueError(f"No standings for season {season}")

    payload = {"season": season, "teams": conferences, "logos": logos, "darkLogos": dark_logos}
    path = resolve_repo_path("app/team-conferences.json")
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Wrote {len(conferences)} conference assignments and {len(logos)} logos to {path}")
    print(f"Included {len(dark_logos)} dark-mode logos")
    if unmatched:
        print("Standings names without a canonical match:", ", ".join(sorted(unmatched)))
    if canonical - conferences.keys():
        print("Canonical teams without standings:", ", ".join(sorted(canonical - conferences.keys())))


if __name__ == "__main__":
    main()
