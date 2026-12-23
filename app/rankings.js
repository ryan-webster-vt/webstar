  // ── Rankings table ──────────────────────────────────────────────────────────
  const csvUrl = '/current_rankings.csv';
  let yesterdayData = {};
  const mobileStatLabels = { AdjOffEff: 'Off. eff.', AdjDefEff: 'Def. eff.' };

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
      const totalColIndex = header.findIndex(h => h.toLowerCase() === 'total');
      const winsColIndex = header.findIndex(h => h.toLowerCase() === 'w');
      const lossesColIndex = header.findIndex(h => h.toLowerCase() === 'l');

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
      headerRow.className = 'stat-table-head';
      headerRow.setAttribute('role', 'row');
      let renderedColIndex = 0;

      header.forEach((cell, colIndex) => {
        if (colIndex === dateColIndex) return;

        const th = document.createElement('th');
        th.textContent = cell;
        th.scope = 'col';
        th.setAttribute('role', 'columnheader');
        const capturedIndex = renderedColIndex;
        th.addEventListener('click', () => sortTable(table, capturedIndex));
        headerRow.appendChild(th);
        renderedColIndex++;

        // Insert "Change" header after Rank
        if (colIndex === rankColIndex) {
          const thChange = document.createElement('th');
          thChange.textContent = 'Change';
          thChange.scope = 'col';
          thChange.setAttribute('role', 'columnheader');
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
        tr.className = 'stat-table-row';
        tr.setAttribute('role', 'row');
        const team = row[teamColIndex]?.trim();

        row.forEach((cell, colIndex) => {
          if (colIndex === dateColIndex) return;

          const td = document.createElement('td');
          td.setAttribute('role', 'cell');
          td.dataset.stat = mobileStatLabels[header[colIndex]] ?? header[colIndex];
          if (colIndex === teamColIndex && team) {
            const link = document.createElement('a');
            link.className = 'team-sheet-link';
            link.href = 'team.html?' + new URLSearchParams({ team });
            link.textContent = team;
            td.appendChild(link);
          } else {
            td.textContent = cell;
          }
          if (colIndex === winsColIndex && lossesColIndex !== -1) {
            const losses = document.createElement('span');
            losses.className = 'compact-record-losses';
            losses.textContent = '–' + (row[lossesColIndex]?.trim() || '—');
            td.dataset.sortValue = cell.trim();
            td.appendChild(losses);
          }
          tr.appendChild(td);

          // Insert Change column after Rank
          if (colIndex === rankColIndex) {
            const tdChange = document.createElement('td');
            tdChange.setAttribute('role', 'cell');
            tdChange.dataset.stat = 'Change';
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
            const movement = document.createElement('span');
            movement.className = 'compact-rank-change ' + (tdChange.className || '');
            movement.textContent = tdChange.textContent;
            td.dataset.sortValue = cell.trim();
            td.appendChild(movement);
            tr.appendChild(tdChange);
          }
        });
        table.appendChild(tr);
      });
      const mobileSort = document.getElementById('rankings-sort');
      if (mobileSort) {
        [...headerRow.children].forEach((heading, index) => {
          const name = mobileStatLabels[heading.textContent] ?? heading.textContent;
          for (const [direction, suffix] of [['asc', 'ascending'], ['desc', 'descending']]) {
            const option = document.createElement('option');
            option.value = index + ':' + direction;
            option.textContent = name + ' · ' + suffix;
            mobileSort.appendChild(option);
          }
        });
        mobileSort.addEventListener('change', () => {
          const [column, direction] = mobileSort.value.split(':');
          sortTable(table, Number(column), direction);
        });
        document.getElementById('rankings-sort-control').hidden = false;
      }

      const conferences = document.getElementById('conference-rankings');
      if (conferences && totalColIndex !== -1) {
        const ratings = filteredRows.map(row => ({
          team: row[teamColIndex]?.trim(),
          total: row[totalColIndex],
        }));
        import('./conference-rankings.js?v=conference-tables')
          .then(async ({ loadTeamMetadata, rankConferences, showConferenceRows }) => {
            const ranked = rankConferences(ratings, await loadTeamMetadata(), maxDate);
            showConferenceRows(conferences, ranked.map(({ name, average }) => ({ name, rating: average })));
          })
          .catch(error => console.warn('Conference rankings unavailable:', error));
      }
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

  function sortTable(table, renderedColIndex, direction) {
    const rowsArray = Array.from(table.rows).slice(1);

    rowsArray.sort((a, b) => {
      const aCell = a.cells[renderedColIndex];
      const bCell = b.cells[renderedColIndex];
      const aText = aCell?.dataset.sortValue ?? aCell?.textContent.trim() ?? '';
      const bText = bCell?.dataset.sortValue ?? bCell?.textContent.trim() ?? '';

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

    const descending = direction ? direction === 'desc' : table.sortedCol === renderedColIndex;
    if (descending) {
      rowsArray.reverse();
      table.sortedCol = null;
    } else {
      table.sortedCol = renderedColIndex;
    }

    rowsArray.forEach(row => table.appendChild(row));
    const mobileSort = document.getElementById('rankings-sort');
    if (mobileSort) mobileSort.value = renderedColIndex + (descending ? ':desc' : ':asc');
  }
