import { teamSheetLink } from './team-sheet-link.js';
import { formatChance, recordProjection } from './team-projections.js';
import { fetchLatestRankings } from './rankings-data.js?v=conference-tables';
import { loadTeamMetadata, rankConferences, showConferenceRows } from './conference-rankings.js?v=conference-tables';

const team = new URLSearchParams(window.location.search).get('team')?.trim();
const title = document.getElementById('team-name');
const status = document.getElementById('team-status');
const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC',
});
const timeFormat = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York',
});
const formatDate = value => dateFormat.format(new Date(value));

function showTeamLogo(lookup) {
  if (!Object.hasOwn(lookup.logos ?? {}, team)) return;

  const logo = document.getElementById('team-logo');
  const light = lookup.logos[team];
  let dark = Object.hasOwn(lookup.darkLogos ?? {}, team) ? lookup.darkLogos[team] : null;
  const updateLogo = () => {
    const useDark = dark && document.documentElement.classList.contains('dark');
    logo.src = useDark ? dark : light;
    logo.classList.toggle('team-logo-light', !useDark);
  };
  logo.addEventListener('load', () => { logo.hidden = false; });
  logo.addEventListener('error', () => {
    if (dark && logo.getAttribute('src') === dark) {
      dark = null;
      updateLogo();
    } else {
      logo.hidden = true;
    }
  });
  document.getElementById('theme-toggle').addEventListener('click', updateLogo);
  updateLogo();
}

function showRanks(snapshot) {
  const ranks = new Map(snapshot.rows.map(row => [row.team, Number(row.rank)]));
  const targets = document.querySelectorAll('[data-rank-team]');
  for (const target of targets) {
    const rank = ranks.get(target.dataset.rankTeam);
    if (Number.isInteger(rank) && rank > 0) {
      target.textContent = '#' + rank;
      target.setAttribute('aria-label', 'Current WebStar rank ' + rank);
      target.hidden = false;
    }
  }

  const current = ranks.get(team);
  const previous = Number(snapshot.previousRows.find(row => row.team === team)?.rank);
  const change = previous - current;
  if (current > 0 && previous > 0 && change) {
    const movement = document.getElementById('team-rank-change');
    movement.className = change > 0 ? 'change-up' : 'change-down';
    movement.textContent = (change > 0 ? '↑' : '↓') + Math.abs(change);
    movement.setAttribute('aria-label', (change > 0 ? 'Up ' : 'Down ') + Math.abs(change) + ' spots');
    movement.hidden = false;
  }
}

function showConference(snapshot, metadata) {
  const conference = rankConferences(snapshot.rows, metadata, snapshot.date)
    .find(group => group.name === metadata.teams[team]);
  if (!conference) return;
  document.getElementById('team-conference-title').textContent = conference.name + ' rankings';
  showConferenceRows(document.getElementById('team-conference-rankings'),
    conference.members.map(member => ({
      name: teamSheetLink(member.team), rating: member.total, current: member.team === team,
    })));
}

function spreadText(spread) {
  if (!Number.isFinite(spread)) return '—';
  if (spread === 0) return 'PK';
  return (spread > 0 ? '+' : '−') + Math.abs(spread).toFixed(1);
}

function gameRow(game, asOf, conferenceRecord, divisionOne) {
  const row = document.createElement('tr');
  row.className = 'stat-table-row';
  row.setAttribute('role', 'row');
  const home = game.home === team;
  const opponent = home ? game.away : game.home;
  const side = home ? 0 : 1;
  const prediction = game.prediction;
  const probability = prediction?.probabilities[side];
  const spread = prediction?.spread;
  const scores = game.scores;
  const won = scores && scores[side] > scores[1 - side];

  row.insertCell().textContent = formatDate(game.date);
  const opponentCell = row.insertCell();
  const matchup = document.createElement('div');
  matchup.className = 'team-opponent';
  const site = document.createElement('span');
  site.className = 'team-site';
  site.textContent = game.neutral ? '(N)' : home ? 'vs.' : '@';
  site.title = game.neutral ? 'Neutral site' : home ? 'Home' : 'Away';
  const opponentName = document.createElement('span');
  matchup.append(site, opponentName);
  if (opponent === 'TBD') {
    const placeholder = document.createElement('span');
    placeholder.textContent = opponent;
    opponentName.appendChild(placeholder);
  } else {
    const rank = document.createElement('span');
    rank.className = 'team-sheet-rank';
    rank.dataset.rankTeam = opponent;
    rank.hidden = true;
    opponentName.append(teamSheetLink(opponent), ' ', rank);
  }
  opponentCell.appendChild(matchup);
  if (divisionOne && game.conference === true) {
    const league = document.createElement('small');
    league.className = 'team-game-conference';
    if (scores) conferenceRecord[won ? 0 : 1]++;
    league.textContent = scores ? 'Conf. ' + conferenceRecord.join('–') : 'Conference';
    opponentCell.appendChild(league);
  }

  const result = row.insertCell();
  if (scores) {
    result.textContent = (won ? 'W ' : 'L ') + scores[side] + '–' + scores[1 - side];
    result.className = 'team-result';
    row.className += won ? ' team-game-win' : ' team-game-loss';
  } else if (game.date >= asOf && game.status === 'Scheduled') {
    result.textContent = game.tipoff ? timeFormat.format(new Date(game.tipoff)) : 'TBD';
  } else {
    result.textContent = game.status === 'Scheduled' ? 'Result pending' : game.status;
  }
  row.insertCell().textContent = Number.isFinite(probability) ? probability.toFixed(1) + '%' : '—';
  row.insertCell().textContent = spreadText(home || !Number.isFinite(spread) ? spread : -spread);
  ['Date (ET)', 'Opponent', 'Result / tipoff', 'Win probability', 'Spread']
    .forEach((label, index) => {
      row.cells[index].dataset.stat = label;
      row.cells[index].setAttribute('role', 'cell');
    });
  return row;
}

function showProjections(games) {
  const included = games.filter(game => game.scores || !/cancel|postpon/i.test(game.status));
  const leagueGames = included.filter(game => game.conference === true);
  const unclassified = included.filter(game => typeof game.conference !== 'boolean').length;
  const overall = recordProjection(included, team);
  const conference = recordProjection(leagueGames, team, unclassified);
  const show = (id, value) => { document.getElementById(id).textContent = value; };

  show('projected-overall', overall.projected?.join('–') ?? '—');
  show('projected-conference', conference.projected?.join('–') ?? '—');
  show('team-overall-record', [overall.wins, overall.losses].join('–'));
  show('team-conference-record', unclassified ? '—' : [conference.wins, conference.losses].join('–'));
  document.getElementById('team-records').hidden = false;
  show('undefeated-overall', formatChance(overall.undefeated));
  show('undefeated-conference', formatChance(conference.undefeated));
  show('winless-overall', formatChance(overall.winless));
  const coverage = [];
  if (overall.missing) {
    coverage.push(overall.missing + (overall.missing === 1 ? ' game has' : ' games have') + ' no win probability');
  }
  if (unclassified) {
    coverage.push(unclassified + (unclassified === 1 ? ' game has' : ' games have') + ' no conference classification');
  }
  show('projection-coverage', coverage.length ? coverage.join(' · ') : '');
}

async function loadSchedule() {
  if (!team) {
    status.textContent = 'Choose a team from Rankings or Today’s Games.';
    return;
  }

  title.textContent = team;
  document.getElementById('team-rank').dataset.rankTeam = team;
  document.title = team + ' Team Sheet | WebStar Analytics';
  const metadataRequest = loadTeamMetadata().then(metadata => {
    showTeamLogo(metadata);
    return metadata;
  }).catch(error => console.warn('Team metadata unavailable:', error));
  const rankSnapshot = fetchLatestRankings(['rank'])
    .catch(error => console.warn('Team sheet rankings unavailable:', error));
  try {
    const response = await fetch('/team_sheets.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('Schedule request failed (' + response.status + ')');
    const data = await response.json();
    const games = data.games.filter(game => game.home === team || game.away === team);
    if (!games.length) {
      status.textContent = 'No games for this team on the published schedule.';
      return;
    }
    games.sort((a, b) => a.date.localeCompare(b.date)
      || (a.tipoff ?? '').localeCompare(b.tipoff ?? ''));
    const metadata = await metadataRequest;
    const divisionOne = metadata?.season === data.season ? new Set(Object.keys(metadata.teams)) : null;
    const countsTowardRecord = game => {
      const opponent = game.home === team ? game.away : game.home;
      return divisionOne?.has(opponent) || opponent === 'TBD';
    };
    const conferenceRecord = [0, 0];
    document.getElementById('schedule-rows')
      .replaceChildren(...games.map(game => gameRow(game, data.as_of, conferenceRecord, countsTowardRecord(game))));

    const season = (data.season - 1) + '–' + String(data.season).slice(-2);
    if (divisionOne) {
      showProjections(games.filter(countsTowardRecord));
    } else {
      document.getElementById('projection-coverage').textContent = 'Division I records are unavailable.';
    }
    status.textContent = season + ' season'
      + (data.ratings_date ? ' · Projections as of ' + formatDate(data.ratings_date) : '');
    document.getElementById('team-schedule').hidden = false;
  } catch (error) {
    status.textContent = 'Could not load the team schedule. Refresh to try again.';
    console.warn('Team schedule unavailable:', error);
  } finally {
    const snapshot = await rankSnapshot;
    if (snapshot) {
      showRanks(snapshot);
      const metadata = await metadataRequest;
      if (metadata) showConference(snapshot, metadata);
    }
  }
}

loadSchedule();
