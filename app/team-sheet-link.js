export function teamSheetLink(team) {
  const link = document.createElement('a');
  link.className = 'team-sheet-link';
  link.href = 'team.html?' + new URLSearchParams({ team });
  link.textContent = team;
  return link;
}
