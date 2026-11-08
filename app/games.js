  // ── Today's Games table ─────────────────────────────────────────────────────
  const gamesUrl = 'https://www.webstaranalytics.com/todays_games.csv';

  document.getElementById('games-sort').addEventListener('change', event => {
    const [column, direction] = event.target.value.split(':');
    document.getElementById('gamesTable')._sortedCol = null;
    sortGamesTable(Number(column));
    if (direction === 'desc') sortGamesTable(Number(column));
  });

  fetch(`${gamesUrl}?t=${Date.now()}`, { cache: 'no-store' })
    .then(r => r.text())
    .then(text => {
      const tbody = document.getElementById('gamesBody');
      const thead = document.getElementById('gamesHeader');

      const delimiter = text.includes('\t') ? '\t' : ',';
      const rows = text.trim().split('\n').map(r => r.split(delimiter).map(c => c.trim()));
      const header = rows[0];
      const dataRows = rows.slice(1);

      const col = name => header.findIndex(h => h.toLowerCase() === name.toLowerCase());

      const idxHome    = col('home_team');
      const idxAway    = col('away_team');
      const idxNeutral = col('is_neutral');
      const idxTime    = col('game_time');
      const idxTV      = col('tv_network');
      const idxSpread  = col('home_team_spread_display');
      const idxHomeWP  = col('home_team_wp');
      const idxAwayWP  = col('away_team_wp');
      const idxDate    = col('date');

      thead.innerHTML = '';
      ['Game', 'Time (ET)', 'TV', 'WebStar Spread', 'Away WP%', 'Home WP%'].forEach((label, i) => {
        const th = document.createElement('th');
        th.textContent = label;
        th.addEventListener('click', () => sortGamesTable(i));
        thead.appendChild(th);
      });

      tbody.innerHTML = '';

      const todayInEasternTime = easternDateKey(new Date());
      const todaysGameRows = idxDate === -1
        ? []
        : dataRows.filter(row => dateValueToEasternDateKey(row[idxDate]) === todayInEasternTime);

      if (todaysGameRows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6">No games today.</td></tr>';
        return;
      }

      // Build row data objects so we can sort and re-render
      const gameRows = todaysGameRows.map(row => {
        const homeTeam  = row[idxHome]   || '—';
        const awayTeam  = row[idxAway]   || '—';
        const isNeutral = (row[idxNeutral] || '').toLowerCase() === 'true' || row[idxNeutral] === '1';
        const gameTime  = row[idxTime]   || '';
        const tv        = row[idxTV]     || '—';
        const spreadRaw = row[idxSpread] ? row[idxSpread].trim() : null;
        const homeWPRaw = row[idxHomeWP] ? parseFloat(row[idxHomeWP]) : null;
        const awayWPRaw = row[idxAwayWP] ? parseFloat(row[idxAwayWP]) : null;

        // Convert game time to Eastern Time
        const { displayTime, sortMinutes } = convertToET(gameTime);

        // Determine spread display (PK for 0)
        let spreadText = '—';
        if (spreadRaw !== null) {
          const spreadNum = parseFloat(spreadRaw);
          if (!isNaN(spreadNum) && spreadNum === 0) {
            spreadText = 'PK';
          } else {
            spreadText = spreadRaw;
          }
        }

        return { homeTeam, awayTeam, isNeutral, displayTime, sortMinutes, tv, spreadText, homeWP: homeWPRaw, awayWP: awayWPRaw };
      });

      // Sort by time (earliest first) by default
      gameRows.sort((a, b) => a.sortMinutes - b.sortMinutes);

      renderGameRows(gameRows, tbody);

      // Attach sorting to the games table
      const gamesTable = document.getElementById('gamesTable');
      gamesTable._gameRows = gameRows;
      gamesTable._sortedCol = null;
    })
    .catch(err => {
      document.getElementById('gamesBody').innerHTML = '<tr><td colspan="6">Could not load games.</td></tr>';
      console.error('Error fetching games CSV:', err);
    });

  function renderGameRows(gameRows, tbody) {
    tbody.innerHTML = '';
    gameRows.forEach(g => {
      const tr = document.createElement('tr');

      // Game (away vs. home)
      const tdGame = document.createElement('td');
      tdGame.textContent = `${g.awayTeam} vs. ${g.homeTeam}`;
      if (g.isNeutral) tdGame.style.fontStyle = 'italic';
      tr.appendChild(tdGame);

      // Time (ET)
      const tdTime = document.createElement('td');
      tdTime.textContent = g.displayTime || '—';
      tr.appendChild(tdTime);

      // TV
      const tdTV = document.createElement('td');
      tdTV.textContent = g.tv;
      tr.appendChild(tdTV);

      // Spread
      const tdSpread = document.createElement('td');
      tdSpread.textContent = g.spreadText;
      tr.appendChild(tdSpread);

      // Away WP%
      const tdAwayWP = document.createElement('td');
      if (g.awayWP !== null) {
        tdAwayWP.textContent = g.awayWP.toFixed(1) + '%';
        tdAwayWP.className = g.awayWP >= 50 ? 'wp-high' : 'wp-low';
      } else {
        tdAwayWP.textContent = '—';
      }
      tr.appendChild(tdAwayWP);

      // Home WP%
      const tdHomeWP = document.createElement('td');
      if (g.homeWP !== null) {
        tdHomeWP.textContent = g.homeWP.toFixed(1) + '%';
        tdHomeWP.className = g.homeWP >= 50 ? 'wp-high' : 'wp-low';
      } else {
        tdHomeWP.textContent = '—';
      }
      tr.appendChild(tdHomeWP);

      // Labels keep every value understandable when rows become mobile cards.
      const labels = ['Game', 'Time (ET)', 'TV', 'WebStar Spread', 'Away WP%', 'Home WP%'];
      Array.from(tr.cells).forEach((cell, index) => {
        cell.dataset.label = labels[index];
      });

      tbody.appendChild(tr);
    });
  }

  function sortGamesTable(colIndex) {
    const gamesTable = document.getElementById('gamesTable');
    const gameRows = gamesTable._gameRows;
    if (!gameRows) return;

    const tbody = document.getElementById('gamesBody');
    const colKeys = ['awayTeam', 'sortMinutes', 'tv', 'spreadText', 'awayWP', 'homeWP'];
    const key = colKeys[colIndex];

    const isNumericKey = ['sortMinutes', 'awayWP', 'homeWP'].includes(key);

    gameRows.sort((a, b) => {
      const aVal = a[key] ?? (isNumericKey ? Infinity : '');
      const bVal = b[key] ?? (isNumericKey ? Infinity : '');
      if (isNumericKey) return aVal - bVal;
      return String(aVal).localeCompare(String(bVal));
    });

    if (gamesTable._sortedCol === colIndex) {
      gameRows.reverse();
      gamesTable._sortedCol = null;
    } else {
      gamesTable._sortedCol = colIndex;
    }

    renderGameRows(gameRows, tbody);
  }

  /**
   * Convert a time string to Eastern Time.
   */
  function convertToET(timeStr) {
    if (!timeStr || timeStr === '—') return { displayTime: timeStr, sortMinutes: Infinity };

    const tzOffsets = {
      'ET': 0, 'EST': 0, 'EDT': 0,
      'CT': 1, 'CST': 1, 'CDT': 1,
      'MT': 2, 'MST': 2, 'MDT': 2,
      'PT': 3, 'PST': 3, 'PDT': 3,
    };

    const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?\s*([A-Z]{2,3})?$/i);
    if (!match) return { displayTime: timeStr, sortMinutes: Infinity };

    let hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const ampm = match[3] ? match[3].toUpperCase() : null;
    const tz = match[4] ? match[4].toUpperCase() : 'ET';

    if (ampm === 'PM' && hours !== 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;

    const offset = tzOffsets[tz] !== undefined ? tzOffsets[tz] : 0;
    let totalMinutes = hours * 60 + minutes + offset * 60;

    totalMinutes = ((totalMinutes % 1440) + 1440) % 1440;

    const etHours24 = Math.floor(totalMinutes / 60);
    const etMinutes = totalMinutes % 60;

    let displayHours = etHours24 % 12;
    if (displayHours === 0) displayHours = 12;
    const displayAmPm = etHours24 >= 12 ? 'PM' : 'AM';
    const displayTime = `${displayHours}:${String(etMinutes).padStart(2, '0')} ${displayAmPm} ET`;

    return { displayTime, sortMinutes: totalMinutes };
  }

  function easternDateKey(date) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  function dateValueToEasternDateKey(value) {
    const dateValue = (value || '').trim();
    const calendarDate = dateValue.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (calendarDate) return `${calendarDate[1]}-${calendarDate[2]}-${calendarDate[3]}`;

    const parsedDate = new Date(dateValue);
    return isNaN(parsedDate) ? '' : easternDateKey(parsedDate);
  }

