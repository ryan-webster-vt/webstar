  // ── Rankings table ──────────────────────────────────────────────────────────
  const csvUrl = 'https://www.webstaranalytics.com/current_rankings.csv';
  let yesterdayData = {};

  function showRankingsError() {
    document.getElementById('csvTable').innerHTML =
      '<tr><td>Could not load rankings.</td></tr>';
  }

  fetch(`${csvUrl}?t=${Date.now()}`, { cache: 'no-store' })
    .then(response => {
      const lastModified = response.headers.get('Last-Modified');
      if (lastModified) {
        const date = new Date(lastModified);
        document.getElementById('last-updated').textContent =
          'Last updated: ' + date.toLocaleDateString() + ' ' + date.toLocaleTimeString();
      }
      return response.text();
    })
    .then(text => {
      const rows = text.trim().split('\n').map(r => r.split(','));

      const header = rows[0].map(h => h.trim());
      const dataRows = rows.slice(1);

      const dateColIndex = header.findIndex(h => h.toLowerCase() === 'date');
      const teamColIndex = header.findIndex(h => h.toLowerCase() === 'team');
      const rankColIndex = header.findIndex(h => h.toLowerCase() === 'rank');

      if (dateColIndex === -1 || teamColIndex === -1 || rankColIndex === -1) {
        console.error('Rankings CSV is missing required columns');
        showRankingsError();
        return;
      }

      const normalizedDates = dataRows.map(r => normalizeDate(r[dateColIndex].trim()));
      const uniqueDates = [...new Set(normalizedDates)].sort().reverse();

      if (uniqueDates.length === 0) {
        showRankingsError();
        return;
      }

      // Get yesterday's data (second most recent date)
      if (uniqueDates.length > 1) {
        const yesterdayDate = uniqueDates[1];
        const yesterdayRows = dataRows.filter((row, i) =>
          normalizeDate(row[dateColIndex].trim()) === yesterdayDate
        );

        yesterdayRows.forEach(row => {
          const team = row[teamColIndex].trim();
          const rank = row[rankColIndex].trim();
          yesterdayData[team] = rank;
        });
      }

      const maxDate = uniqueDates[0];
      const filteredRows = dataRows.filter((row, i) =>
        normalizeDate(row[dateColIndex].trim()) === maxDate
      );

      const table = document.getElementById('csvTable');
      table.innerHTML = '';

      const headerRow = document.createElement('tr');
      let renderedColIndex = 0;

      header.forEach((cell, colIndex) => {
        if (colIndex === dateColIndex) return;

        const th = document.createElement('th');
        th.textContent = cell;
        const capturedIndex = renderedColIndex;
        th.addEventListener('click', () => sortTable(table, capturedIndex));
        headerRow.appendChild(th);
        renderedColIndex++;

        // Insert "Change" header after Rank
        if (colIndex === rankColIndex) {
          const thChange = document.createElement('th');
          thChange.textContent = 'Change';
          thChange.style.cursor = 'pointer';
          const changeIndex = renderedColIndex;
          thChange.addEventListener('click', () => sortTable(table, changeIndex));
          headerRow.appendChild(thChange);
          renderedColIndex++;
        }
      });
      table.appendChild(headerRow);

      filteredRows.forEach(row => {
        const tr = document.createElement('tr');
        const team = row[teamColIndex]?.trim();

        row.forEach((cell, colIndex) => {
          if (colIndex === dateColIndex) return;

          const td = document.createElement('td');
          td.textContent = cell;
          tr.appendChild(td);

          // Insert Change column after Rank
          if (colIndex === rankColIndex && team) {
            const tdChange = document.createElement('td');
            const currentRank = parseInt(cell, 10);
            const previousRank = yesterdayData[team];

            if (previousRank) {
              const prevRankNum = parseInt(previousRank, 10);
              const changeValue = prevRankNum - currentRank;

              if (changeValue > 0) {
                tdChange.textContent = `↑${changeValue}`;
                tdChange.className = 'change-up';
              } else if (changeValue < 0) {
                tdChange.textContent = `↓${Math.abs(changeValue)}`;
                tdChange.className = 'change-down';
              } else {
                tdChange.textContent = '—';
              }
            } else {
              tdChange.textContent = '—';
            }
            tr.appendChild(tdChange);
          }
        });
        table.appendChild(tr);
      });
    })
    .catch(error => {
      console.error('Error fetching rankings CSV:', error);
      showRankingsError();
    });

  function normalizeDate(d) {
    const date = new Date(d);
    if (isNaN(date)) return '';
    return date.toISOString().split('T')[0];
  }

  function sortTable(table, renderedColIndex) {
    const rowsArray = Array.from(table.rows).slice(1);

    rowsArray.sort((a, b) => {
      const aText = a.cells[renderedColIndex]?.textContent?.trim() ?? '';
      const bText = b.cells[renderedColIndex]?.textContent?.trim() ?? '';

      // Handle arrow indicators in Change column (↑3, ↓2, —)
      const isChangeVal = t => t.startsWith('↑') || t.startsWith('↓');
      if (isChangeVal(aText) || isChangeVal(bText)) {
        const parseChange = t => {
          if (t.startsWith('↑')) return parseFloat(t.slice(1));
          if (t.startsWith('↓')) return -parseFloat(t.slice(1));
          return 0;
        };
        return parseChange(aText) - parseChange(bText);
      }

      const aNum = parseFloat(aText);
      const bNum = parseFloat(bText);
      if (!isNaN(aNum) && !isNaN(bNum)) return aNum - bNum;

      return aText.localeCompare(bText);
    });

    if (table.sortedCol === renderedColIndex) {
      rowsArray.reverse();
      table.sortedCol = null;
    } else {
      table.sortedCol = renderedColIndex;
    }

    rowsArray.forEach(row => table.appendChild(row));
  }
