(() => {
  const grid = document.getElementById('games-grid');
  const status = document.getElementById('games-status');
  const search = document.getElementById('games-search');
  const sort = document.getElementById('games-sort');
  const template = document.getElementById('game-card');
  const dateFormat = new Intl.DateTimeFormat('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  const easternDateFormat = new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/New_York',
  });
  const zoneOffsets = {
    ET: 0, EST: 0, EDT: 0, CT: 1, CST: 1, CDT: 1,
    MT: 2, MST: 2, MDT: 2, PT: 3, PST: 3, PDT: 3,
  };
  let games = [];

  function parseSchedule(text) {
    const delimiter = text.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : ',';
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;

    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '"') {
        if (quoted && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = !quoted;
        }
      } else if (!quoted && char === delimiter) {
        row.push(field.trim());
        field = '';
      } else if (!quoted && (char === '\r' || char === '\n')) {
        if (char === '\r' && text[i + 1] === '\n') i++;
        row.push(field.trim());
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += char;
      }
    }
    if (quoted) throw new Error('Unclosed schedule field');
    if (field || row.length) rows.push([...row, field.trim()]);

    const headers = (rows.shift() || []).map(header => header.toLowerCase());
    if (!headers.includes('home_team') || !headers.includes('away_team')) {
      throw new Error('Unexpected schedule columns');
    }
    return rows.filter(cells => cells.some(Boolean)).map(cells =>
      Object.fromEntries(headers.map((header, i) => [header, cells[i] ?? ''])));
  }

  function scheduleDate(value) {
    if (!value) return '';

    // The publisher writes the Eastern calendar date at the start of its timestamp.
    const isoDate = value.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    if (isoDate) {
      const date = new Date(isoDate);
      return Number.isFinite(+date) && date.toISOString().startsWith(isoDate) ? isoDate : '';
    }

    const parsed = new Date(value);
    if (!Number.isFinite(+parsed)) return '';
    const parts = Object.fromEntries(easternDateFormat.formatToParts(parsed)
      .map(part => [part.type, part.value]));
    return [parts.year, parts.month, parts.day].join('-');
  }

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

  function fillTeam(team, name, probability) {
    team.querySelector('strong').textContent = name;
    const value = team.querySelector('dd');
    value.textContent = probability === null ? '—' : probability.toFixed(1) + '%';
    value.setAttribute('aria-label', probability === null
      ? 'Win probability unavailable'
      : value.textContent + ' win probability');
    value.classList.toggle('wp-high', probability > 50);
  }

  function gameCard(game) {
    const card = template.content.cloneNode(true);
    card.querySelector('article').setAttribute('aria-label', game.awayTeam + ' vs. ' + game.homeTeam);
    card.querySelector('.game-time').textContent = game.displayTime;
    card.querySelector('.game-tv').textContent = game.tv || 'TV TBD';
    card.querySelector('.game-spread strong').textContent = game.spreadText;
    card.querySelector('.game-neutral').hidden = !game.isNeutral;
    fillTeam(card.querySelector('.game-away'), game.awayTeam, game.awayWP);
    fillTeam(card.querySelector('.game-home'), game.homeTeam, game.homeWP);
    return card;
  }

  function renderGames() {
    const query = search.value.trim().toLowerCase();
    const [key, direction] = sort.value.split(':');
    const matching = games.filter(game =>
      [game.awayTeam, game.homeTeam].some(team => team.toLowerCase().includes(query)));

    matching.sort((a, b) => {
      const left = a[key];
      const right = b[key];
      if (left === null) return right === null ? 0 : 1;
      if (right === null) return -1;
      const order = typeof left === 'string' ? left.localeCompare(right) : left - right;
      return direction === 'desc' ? -order : order;
    });

    const count = matching.length;
    if (!games.length) {
      status.textContent = 'No games on the published schedule.';
    } else if (!count) {
      status.textContent = 'No games match your search.';
    } else {
      const total = count === games.length ? String(count) : count + ' of ' + games.length;
      const noun = games.length === 1 ? 'game' : 'games';
      status.textContent = total + ' ' + noun + ' · All times Eastern';
    }
    grid.replaceChildren(...matching.map(gameCard));
  }

  async function loadSchedule() {
    try {
      const response = await fetch('/todays_games.csv?t=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) throw new Error('Schedule request failed (' + response.status + ')');
      const rows = parseSchedule(await response.text());
      const dates = rows.map(row => scheduleDate(row.date));
      const latest = dates.reduce((date, candidate) => candidate > date ? candidate : date, '');

      // Keep the last published slate visible until the daily pipeline replaces it.
      games = rows.filter((row, i) => dates[i] === latest).map(toGame);
      if (latest) document.getElementById('games-date').textContent = dateFormat.format(new Date(latest));
      document.getElementById('games-controls').hidden = games.length === 0;
      renderGames();
    } catch (error) {
      status.textContent = 'Could not load the schedule. Refresh to try again.';
      console.error('Error fetching games CSV:', error);
    }
  }

  search.addEventListener('input', renderGames);
  sort.addEventListener('change', renderGames);
  loadSchedule();
})();
