from datetime import date

from scripts.publish_team_sheets import (
    build_team_sheets,
    game_record,
    inactive_espn_team,
    scoreboard_day,
)


def test_saved_forecasts_and_future_projections_follow_the_game_sides():
    today = date(2026, 12, 19)
    archive = [{
        "game_id": "100.0", "game_day": "December 18, 2026", "home_team": "Duke",
        "away_team": "Virginia Tech", "home_score": "81.0", "away_score": "74.0",
        "home_team_spread": "-7.0", "home_team_wp": "73", "is_neutral": "1.0",
    }]
    daily = [{**archive[0], "game_id": "200", "date": "2026-12-19 02:00:00-05:00",
              "home_team_spread": "-5.0", "home_team_wp": "69"}]
    master = [{
        "game_id": "99", "game_day": "December 17, 2026", "team": "Duke Blue Devils",
        "opp_team": "North Carolina Tar Heels", "home_team": "Duke Blue Devils",
        "team_pts": "80", "opp_pts": "70", "is_neutral": "False",
    }]
    scoreboard = [
        game_record("100", date(2026, 12, 18), "Virginia Tech", "Duke", True,
                    status="Final", scores=[74, 81], scheduled=False),
        game_record("200", today, "Duke", "Virginia Tech", True,
                    status="Scheduled", scheduled=True),
        game_record("300", date(2026, 12, 20), "Virginia Tech", "Duke", False,
                    status="Scheduled", scheduled=True, conference=True),
        game_record("400", date(2026, 12, 21), "Duke", "TBD", True,
                    status="Scheduled", scheduled=True),
    ]
    rankings = [
        {"Date": "12/18/2026", "Team": "Duke", "Total": "-20"},
        {"Date": "2026-12-19", "Team": "Duke", "Total": "20"},
        {"Date": "2026-12-19", "Team": "Virginia Tech", "Total": "10"},
    ]
    result = build_team_sheets(master, archive, daily, rankings, scoreboard,
                               {"Duke", "Virginia Tech", "North Carolina"}, today, 2027,
                               previous=[{"id": "99", "scores": [80, 70], "conference": False}])
    old, final, current, future, tbd = result["games"]
    assert old["away"] == "North Carolina"
    assert old["scores"] == [80, 70]
    assert old["conference"] is False
    assert "prediction" not in old
    assert final["scores"] == [74, 81]
    assert final["prediction"] == {
        "source": "Archived", "spread": 7, "probabilities": [27, 73],
    }
    assert current["prediction"] == {
        "source": "Game day", "spread": -5, "probabilities": [69, 31],
    }
    assert future["prediction"] == {
        "source": "Projected", "spread": 3.9, "probabilities": [34.86, 65.14],
    }
    assert future["conference"] is True
    assert "prediction" not in tbd


def test_scoreboard_uses_eastern_game_day_and_ignores_scheduled_zero_scores(monkeypatch):
    import io
    import json

    competition = {
        "date": "2027-01-03T02:00Z", "timeValid": True, "neutralSite": True,
        "conferenceCompetition": True, "type": {"abbreviation": "TRNMNT"},
        "status": {"type": {"name": "STATUS_SCHEDULED", "description": "Scheduled",
                            "completed": False}},
        "competitors": [
            {"homeAway": "home", "team": {"displayName": "Duke Blue Devils"}, "score": "0"},
            {"homeAway": "away", "team": {"displayName": "Virginia Tech Hokies"}, "score": "0"},
        ],
    }
    body = json.dumps({"events": [{"id": "123", "competitions": [competition]}]}).encode()
    monkeypatch.setattr("scripts.publish_team_sheets.urlopen", lambda *args, **kw: io.BytesIO(body))
    [game] = scoreboard_day(date(2027, 1, 2))
    assert game["date"] == "2027-01-02"
    assert game["home"] == "Duke"
    assert game["scores"] is None
    assert game["neutral"]
    assert game["conference"] is False


def test_non_division_i_assumption_only_applies_to_confirmed_upcoming_matchups():
    today = date(2026, 12, 19)
    tomorrow = date(2026, 12, 20)
    scoreboard = [
        game_record("101", today, "Duke", "Non-D1 College", False,
                    status="Final", scores=[72, 75], inactive_away=True),
        game_record("102", today, "Duke", "Non-D1 College", False,
                    status="Scheduled", scheduled=True, inactive_away=True),
        game_record("103", tomorrow, "Non-D1 College", "Duke", False,
                    status="Scheduled", scheduled=True, inactive_home=True),
        game_record("104", tomorrow, "Duke", "Unmatched Division I Team", False,
                    status="Scheduled", scheduled=True),
        game_record("105", tomorrow, "Duke", "TBD", True,
                    status="Scheduled", scheduled=True, inactive_away=True),
        game_record("106", tomorrow, "Duke", "Non-D1 College", False,
                    status="Postponed", scheduled=False, inactive_away=True),
    ]
    result = build_team_sheets([], [], [], [], scoreboard, {"Duke"}, today, 2027)
    played, home, away, unmatched, tbd, postponed = result["games"]
    assert played["scores"] == [72, 75]
    assert played["conference"] is False
    assert "prediction" not in played
    assert home["prediction"] == {
        "source": "Non-Division I assumption", "spread": None, "probabilities": [100, 0],
    }
    assert away["prediction"]["probabilities"] == [0, 100]
    assert not home["conference"] and not away["conference"]
    assert all("prediction" not in game for game in (unmatched, tbd, postponed))
    assert inactive_espn_team({"team": {"id": "144", "isActive": False}})
    assert not inactive_espn_team({"team": {"id": "0", "isActive": False}})
    assert not inactive_espn_team({"team": {"id": "144", "isActive": True}})
