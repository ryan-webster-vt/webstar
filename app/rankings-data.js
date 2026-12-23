const easternDateFormat = new Intl.DateTimeFormat('en-US', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/New_York',
});

export function parseCSV(text, requiredColumns) {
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
  if (quoted) throw new Error('Unclosed CSV field');
  if (field || row.length) rows.push([...row, field.trim()]);

  const headers = (rows.shift() || []).map(header => header.toLowerCase());
  if (!requiredColumns.every(column => headers.includes(column))) {
    throw new Error('Unexpected CSV columns: expected ' + requiredColumns.join(', '));
  }
  return rows.filter(cells => cells.some(Boolean)).map(cells =>
    Object.fromEntries(headers.map((header, i) => [header, cells[i] ?? ''])));
}

function calendarDate(value) {
  if (!value) return '';

  // CSV dates identify a calendar day. The schedule can include an Eastern timestamp.
  let isoDate = value.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  const slashDate = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashDate) {
    const [, month, day, year] = slashDate;
    isoDate = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  }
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

export function latestSnapshot(rows) {
  const dates = rows.map(row => calendarDate(row.date));
  const date = dates.reduce((latest, candidate) => candidate > latest ? candidate : latest, '');
  const previousDate = dates.reduce((latest, candidate) =>
    candidate < date && candidate > latest ? candidate : latest, '');
  return {
    date,
    rows: rows.filter((row, i) => dates[i] === date),
    previousRows: previousDate ? rows.filter((row, i) => dates[i] === previousDate) : [],
  };
}

export async function fetchLatestRankings(columns) {
  const response = await fetch('/current_rankings.csv?t=' + Date.now(), { cache: 'no-store' });
  if (!response.ok) throw new Error('Rankings request failed (' + response.status + ')');
  const rows = parseCSV(await response.text(), ['team', 'date', ...columns]);
  return latestSnapshot(rows);
}
