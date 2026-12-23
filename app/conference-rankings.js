export async function loadTeamMetadata() {
  const response = await fetch('team-conferences.json?v=20261205-dark-logos');
  if (!response.ok) throw new Error('Team metadata request failed (' + response.status + ')');
  return response.json();
}

export function rankConferences(rows, metadata, date) {
  const month = Number(date.slice(5, 7));
  const season = Number(date.slice(0, 4)) + (month >= 7 ? 1 : 0);
  if (metadata.season !== season) return [];

  const groups = new Map();
  for (const { team, total } of rows) {
    if (!Object.hasOwn(metadata.teams, team) || !total?.trim() || !Number.isFinite(Number(total))) continue;
    const conference = metadata.teams[team];
    if (!groups.has(conference)) groups.set(conference, []);
    groups.get(conference).push({ team, total: Number(total) });
  }

  return Array.from(groups, ([name, members]) => ({
    name,
    average: members.reduce((sum, member) => sum + member.total, 0) / members.length,
    members: members.sort((a, b) => b.total - a.total || a.team.localeCompare(b.team)),
  })).sort((a, b) => b.average - a.average || a.name.localeCompare(b.name));
}

export function showConferenceRows(section, entries) {
  if (!entries.length) return;
  const rows = entries.map(({ name, rating, current }, index) => {
    const row = document.createElement('tr');
    row.className = 'stat-table-row';
    if (current) {
      row.classList.add('conference-current-team');
      row.setAttribute('aria-current', 'true');
    }
    row.insertCell().textContent = index + 1;
    row.insertCell().append(name);
    row.insertCell().textContent = rating.toFixed(2);
    return row;
  });
  section.querySelector('tbody').replaceChildren(...rows);
  section.hidden = false;
}
