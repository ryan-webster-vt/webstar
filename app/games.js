import { teamSheetLink } from './team-sheet-link.js';

(async () => {
  const { fetchLatestRankings, latestSnapshot, parseCSV } =
    await import('./rankings-data.js?v=20261206-matchup');
  const grid = document.getElementById('games-grid');
  const status = document.getElementById('games-status');
  const search = document.getElementById('games-search');
  const conference = document.getElementById('games-conference');
  const sort = document.getElementById('games-sort');
  const template = document.getElementById('game-card');
  const dateFormat = new Intl.DateTimeFormat('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  const zoneOffsets = {
    ET: 0, EST: 0, EDT: 0, CT: 1, CST: 1, CDT: 1,
    MT: 2, MST: 2, MDT: 2, PT: 3, PST: 3, PDT: 3,
  };
  let games = [];
  let teamConferences = {};
  let teamLogos = {};
  let darkTeamLogos = {};
  let teamRanks = new Map();
  let teamRecords;

  function convertToET(value) {
    if (!value || value === '—' || value.toUpperCase() === 'TBD') {
      return { displayTime: 'Tipoff TBD', sortMinutes: null };
    }

    const match = value.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?\s*([A-Z]{2,3})?$/i);
    if (!match) return { displayTime: value, sortMinutes: null };

    const [, hour, minute, meridiem, zone = 'ET'] = match;
    const hours = meridiem
      ? Number(hour) % 12 + (meridiem.toUpperCase() === 'PM' ? 12 : 0)
      : Number(hour);
    const minutes = Number(minute);
    const offset = zoneOffsets[zone.toUpperCase()] ?? 0;
    const sortMinutes = (hours * 60 + minutes + offset * 60) % 1440;
    const easternHour = Math.floor(sortMinutes / 60);
    const period = easternHour < 12 ? 'AM' : 'PM';
    const displayTime = [easternHour % 12 || 12, minute].join(':') + ' ' + period + ' ET';
    return { displayTime, sortMinutes };
  }

  function readNumber(value) {
    if (!value) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function toGame(row) {
    const homeTeam = row.home_team || 'TBD';
    const spreadDisplay = row.home_team_spread_display;
    const spread = readNumber(row.home_team_spread)
      ?? readNumber(spreadDisplay?.match(/(?:^|\s)([+-]?\d+(?:\.\d+)?)$/)?.[1]);
    const spreadText = spread === 0 || /^PK$/i.test(spreadDisplay) ? 'PK'
      : spreadDisplay || (spread === null ? '—' : homeTeam + ' ' + (spread > 0 ? '+' : '') + spread);

    return {
      id: row.game_id,
      homeTeam,
      awayTeam: row.away_team || 'TBD',
      isNeutral: /^(true|1)$/i.test(row.is_neutral),
      tv: row.tv_network || null,
      spread,
      spreadText,
      homeWP: readNumber(row.home_team_wp),
      awayWP: readNumber(row.away_team_wp),
      ...convertToET(row.game_time),
    };
  }

  function setLogoSource(logo, source) {
    if (logo.getAttribute('src') === source) return;
    logo.hidden = false;
    logo.classList.toggle('game-logo-light', source === logo.dataset.lightSrc);
    logo.src = source;
  }

  function updateLogoTheme(logo) {
    const isDark = document.documentElement.classList.contains('dark');
    setLogoSource(logo, (isDark && logo.dataset.darkSrc) || logo.dataset.lightSrc);
  }

  function fillTeam(team, name, probability) {
    const label = team.querySelector('strong');
    if (name === 'TBD') {
      label.textContent = name;
    } else {
      label.appendChild(teamSheetLink(name));
    }
    const rank = teamRanks.get(name);
    if (rank !== undefined) {
      const badge = document.createElement('span');
      badge.className = 'game-rank';
      badge.title = 'WebStar rank';
      badge.textContent = '#' + rank;
      label.prepend(badge, ' ');
    }
    if (teamRecords && (rank !== undefined || Object.hasOwn(teamConferences, name))) {
      const record = document.createElement('span');
      const [wins, losses] = teamRecords.get(name) ?? [0, 0];
      record.className = 'game-record';
      record.textContent = '(' + wins + '–' + losses + ')';
      record.setAttribute('aria-label', wins + ' wins, ' + losses + ' losses');
      label.append(' ', record);
    }
    if (Object.hasOwn(teamLogos, name)) {
      const logo = document.createElement('img');
      logo.className = 'game-logo';
      logo.alt = '';
      logo.width = logo.height = 28;
      logo.loading = 'lazy';
      logo.decoding = 'async';
      logo.referrerPolicy = 'no-referrer';
      logo.dataset.lightSrc = teamLogos[name];
      if (Object.hasOwn(darkTeamLogos, name)) logo.dataset.darkSrc = darkTeamLogos[name];
      logo.addEventListener('error', () => {
        if (logo.getAttribute('src') === logo.dataset.lightSrc) {
          logo.hidden = true;
        } else {
          setLogoSource(logo, logo.dataset.lightSrc);
        }
      });
      updateLogoTheme(logo);
      team.querySelector('dt').prepend(logo);
    }
    const value = team.querySelector('dd');
    value.textContent = probability === null ? '—' : probability.toFixed(1) + '%';
    value.setAttribute('aria-label', probability === null
      ? 'Win probability unavailable'
      : value.textContent + ' win probability');
    value.classList.toggle('wp-high', probability > 50);
  }

  function gameCard(game) {
    const card = template.content.cloneNode(true);
    const matchup = game.awayTeam + ' vs. ' + game.homeTeam;
    card.querySelector('article').setAttribute('aria-label', matchup);
    card.querySelector('.game-time').textContent = game.displayTime;
    card.querySelector('.game-tv').textContent = game.tv || 'TV TBD';
    card.querySelector('.game-spread strong').textContent = game.spreadText;
    card.querySelector('.game-neutral').hidden = !game.isNeutral;
    if (/^[1-9]\d*$/.test(game.id)) {
      const link = card.querySelector('.game-espn');
      link.href = 'https://www.espn.com/mens-college-basketball/game/_/gameId/' + game.id;
      link.setAttribute('aria-label', 'View on ESPN: ' + matchup);
      link.hidden = false;
    }
    fillTeam(card.querySelector('.game-away'), game.awayTeam, game.awayWP);
    fillTeam(card.querySelector('.game-home'), game.homeTeam, game.homeWP);
    return card;
  }

  function renderGames() {
    const query = search.value.trim().toLowerCase();
    const selectedConference = conference.value;
    const [key, direction] = sort.value.split(':');
    const sortValue = key === 'averageRank' ? averageRank : game => game[key];
    const matching = games.filter(game => {
      const teams = [game.awayTeam, game.homeTeam];
      return teams.some(team => team.toLowerCase().includes(query))
        && (!selectedConference || teams.some(team => teamConferences[team] === selectedConference));
    });

    matching.sort((a, b) => {
      const left = sortValue(a);
      const right = sortValue(b);
      if (left === null) return right === null ? 0 : 1;
      if (right === null) return -1;
      const order = typeof left === 'string' ? left.localeCompare(right) : left - right;
      return direction === 'desc' ? -order : order;
    });

    const count = matching.length;
    if (!games.length) {
      status.textContent = 'No games on the published schedule.';
    } else if (!count) {
      status.textContent = 'No games match your filters.';
    } else {
      const total = count === games.length ? String(count) : count + ' of ' + games.length;
      const noun = games.length === 1 ? 'game' : 'games';
      status.textContent = total + ' ' + noun + ' · All times Eastern';
    }
    grid.replaceChildren(...matching.map(gameCard));
  }

  function averageRank(game) {
    const homeRank = teamRanks.get(game.homeTeam);
    const awayRank = teamRanks.get(game.awayTeam);
    if (homeRank === undefined || awayRank === undefined) return null;
    return (homeRank + awayRank) / 2;
  }

  async function loadTeamMetadata(date) {
    try {
      const response = await fetch('team-conferences.json?v=20261205-dark-logos');
      if (!response.ok) throw new Error('Conference lookup failed (' + response.status + ')');
      const lookup = await response.json();
      teamLogos = lookup.logos ?? {};
      darkTeamLogos = lookup.darkLogos ?? {};
      const season = date && Number(date.slice(0, 4)) + (date.slice(5, 7) >= '07' ? 1 : 0);
      if (!lookup.teams || (season && lookup.season !== season)) {
        throw new Error('No conference lookup for this schedule');
      }
      teamConferences = lookup.teams;
      const conferences = new Set();
      for (const { awayTeam, homeTeam } of games) {
        for (const team of [awayTeam, homeTeam]) {
          if (Object.hasOwn(teamConferences, team)) conferences.add(teamConferences[team]);
        }
      }
      const options = [...conferences].sort((a, b) => a.localeCompare(b))
        .map(name => new Option(name, name));
      conference.replaceChildren(new Option('All conferences', ''), ...options);
      conference.disabled = options.length === 0;
    } catch (error) {
      conference.replaceChildren(new Option('Conferences unavailable', ''));
      console.warn('Could not load team conferences:', error);
    }
    renderGames();
  }

  async function loadRankings() {
    try {
      const snapshot = await fetchLatestRankings(['rank']);
      if (!snapshot.date) return;
      for (const row of snapshot.rows) {
        const rank = readNumber(row.rank);
        if (row.team && Number.isInteger(rank) && rank > 0) teamRanks.set(row.team, rank);
      }
      if (teamRanks.size) renderGames();
    } catch (error) {
      console.warn('Could not load WebStar ranks:', error);
    }
  }

  async function loadTeamRecords() {
    try {
      const response = await fetch('/team_sheets.json', { cache: 'no-cache' });
      if (!response.ok) throw new Error('Team sheet request failed (' + response.status + ')');
      const snapshot = await response.json();
      const records = new Map();
      for (const { home, away, scores } of snapshot.games) {
        if (!scores) continue;
        const winner = scores[0] > scores[1] ? home : away;
        for (const name of [home, away]) {
          if (!records.has(name)) records.set(name, [0, 0]);
          records.get(name)[name === winner ? 0 : 1]++;
        }
      }
      teamRecords = records;
      renderGames();
    } catch (error) {
      console.warn('Could not load team records:', error);
    }
  }

  async function loadSchedule() {
    try {
      const response = await fetch('/todays_games.csv?t=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) throw new Error('Schedule request failed (' + response.status + ')');
      const rows = parseCSV(await response.text(), ['home_team', 'away_team']);
      const snapshot = latestSnapshot(rows);

      // Keep the last published slate visible until the daily pipeline replaces it.
      games = snapshot.rows.map(toGame);
      if (snapshot.date) {
        document.getElementById('games-date').textContent = dateFormat.format(new Date(snapshot.date));
      }
      document.getElementById('games-controls').hidden = games.length === 0;
      renderGames();
      if (games.length) {
        loadTeamMetadata(snapshot.date);
        loadRankings();
        loadTeamRecords();
      }
    } catch (error) {
      status.textContent = 'Could not load the schedule. Refresh to try again.';
      console.error('Error fetching games CSV:', error);
    }
  }

  search.addEventListener('input', renderGames);
  conference.addEventListener('change', renderGames);
  sort.addEventListener('change', renderGames);
  document.getElementById('theme-toggle').addEventListener('click', () => {
    grid.querySelectorAll('.game-logo').forEach(updateLogoTheme);
  });
  loadSchedule();
})();
