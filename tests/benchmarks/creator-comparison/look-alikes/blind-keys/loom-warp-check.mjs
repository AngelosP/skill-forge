function csvCell(value) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function solve(input) {
  const { lower, upper, beams } = input;
  const rows = ['beam,reason'];
  for (const { beam, left, right, frayed } of beams) {
    let reason;
    if (frayed) reason = 'frayed';
    else if (left === null || right === null) reason = 'unread';
    else if (left < lower || right < lower) reason = 'slack';
    else if (left > upper || right > upper) reason = 'tight';
    else continue;
    rows.push(`${csvCell(beam)},${reason}`);
  }
  return { 'warp-holds.csv': rows.join('\n') + '\n' };
}
