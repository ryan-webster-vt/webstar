import { fetchLatestRankings } from './rankings-data.js?v=20261206-matchup';

const first = document.getElementById('matchup-first');
const second = document.getElementById('matchup-second');
const venue = document.getElementById('matchup-venue');
const ratingsDate = document.getElementById('matchup-ratings-date');
const status = document.getElementById('matchup-status');
const result = document.getElementById('matchup-result');
const spread = document.getElementById('matchup-spread');
const firstName = document.getElementById('matchup-first-name');
const secondName = document.getElementById('matchup-second-name');
const firstWin = document.getElementById('matchup-first-win');
const secondWin = document.getElementById('matchup-second-win');
const share = document.getElementById('matchup-share');
const ratings = new Map();

// Normal CDF approximation from Abramowitz and Stegun, formula 26.2.17.
function normalCDF(z) {
  if (z === 0) return 0.5;
  const x = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * x);
  const polynomial = t * (0.319381530 + t * (-0.356563782
    + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * polynomial;
  return z < 0 ? tail : 1 - tail;
}

function showProjection() {
  const firstTeam = first.value;
  const secondTeam = second.value;
  venue.options[1].textContent = firstTeam + ' home court';
  venue.options[2].textContent = secondTeam + ' home court';

  if (firstTeam === secondTeam) {
    status.textContent = 'Select two different teams.';
    result.hidden = true;
    return;
  }

  // Match the rating multiplier, home edge, and margin standard deviation in the daily pipeline.
  const homeEdge = { first: 2.9, second: -2.9, neutral: 0 };
  const margin = (ratings.get(firstTeam) - ratings.get(secondTeam)) * 0.679 + homeEdge[venue.value];
  const points = Math.round(Math.abs(margin) * 10) / 10;
  const probability = normalCDF(margin / 10) * 100;
  const roundedPercent = Math.round(probability * 10) / 10;

  status.textContent = '';
  spread.textContent = points === 0 ? 'Pick’em'
    : (margin > 0 ? firstTeam : secondTeam) + ' −' + points.toFixed(1);
  firstName.textContent = firstTeam;
  secondName.textContent = secondTeam;
  firstWin.textContent = roundedPercent.toFixed(1) + '%';
  secondWin.textContent = (100 - roundedPercent).toFixed(1) + '%';
  share.style.width = probability + '%';
  result.hidden = false;
}

async function loadTeams() {
  try {
    const snapshot = await fetchLatestRankings(['total']);
    for (const row of snapshot.rows) {
      const rating = row.total === '' ? NaN : Number(row.total);
      if (row.team && Number.isFinite(rating)) ratings.set(row.team, rating);
    }
    if (!snapshot.date || ratings.size < 2) throw new Error('Fewer than two rated teams in the latest snapshot');

    const teams = [...ratings.keys()].sort((a, b) => a.localeCompare(b));
    for (const select of [first, second]) {
      select.replaceChildren(...teams.map(team => new Option(team, team)));
      select.disabled = false;
    }
    const byRating = teams.slice().sort((a, b) => ratings.get(b) - ratings.get(a));
    first.value = byRating[0];
    second.value = byRating[1];
    venue.disabled = false;

    const format = new Intl.DateTimeFormat('en-US', {
      month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    });
    ratingsDate.textContent = 'WebStar ratings as of ' + format.format(new Date(snapshot.date));
    showProjection();
  } catch (error) {
    ratingsDate.textContent = 'Could not load WebStar ratings. Refresh to try again.';
    console.warn('Matchup ratings unavailable:', error);
  }
}

for (const select of [first, second, venue]) select.addEventListener('change', showProjection);
loadTeams();
