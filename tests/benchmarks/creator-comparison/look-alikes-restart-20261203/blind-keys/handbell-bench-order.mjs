function csvCell(value) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function solve(input) {
  const scored = input.bells.map(({ bell, looseHandle, playMm, rimNicks }, index) => ({
    bell,
    index,
    points: (looseHandle ? 3 : 0) + (playMm >= 2 ? 2 : 0) + Math.min(rimNicks, 2),
  })).filter(({ points }) => points !== 0);
  scored.sort((a, b) => b.points - a.points || a.index - b.index);
  const rows = ['bell,points', ...scored.map(({ bell, points }) => `${csvCell(bell)},${points}`)];
  return { 'voicing-bench.csv': rows.join('\n') + '\n' };
}
