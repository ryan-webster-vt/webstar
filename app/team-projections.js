export function recordProjection(games, team, missingClassification = 0) {
  let wins = 0;
  let losses = 0;
  let expectedWins = 0;
  let winAll = 1;
  let loseAll = 1;
  let missing = 0;

  for (const game of games) {
    const side = game.home === team ? 0 : 1;
    if (game.scores) {
      if (game.scores[side] > game.scores[1 - side]) wins++;
      else losses++;
      continue;
    }
    const percent = game.prediction?.probabilities[side];
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      missing++;
      continue;
    }
    const chance = percent / 100;
    expectedWins += chance;
    winAll *= chance;
    loseAll *= 1 - chance;
  }

  const complete = games.length > 0 && missing === 0 && missingClassification === 0;
  const projectedWins = wins + Math.round(expectedWins);
  return {
    wins,
    losses,
    missing,
    projected: complete ? [projectedWins, games.length - projectedWins] : null,
    undefeated: losses || winAll === 0 ? 0 : complete ? winAll : null,
    winless: wins || loseAll === 0 ? 0 : complete ? loseAll : null,
  };
}

export function formatChance(chance) {
  if (chance === null) return '—';
  if (chance === 0 || chance === 1) return (chance * 100) + '%';
  if (chance < 0.0001) return '<0.01%';
  if (chance > 0.9999) return '>99.99%';
  return new Intl.NumberFormat('en-US', {
    style: 'percent', maximumFractionDigits: 2,
  }).format(chance);
}
