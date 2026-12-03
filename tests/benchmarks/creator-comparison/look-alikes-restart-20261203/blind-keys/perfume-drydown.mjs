function csvField(text) {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function solve(input) {
  const best = new Map();
  for (const candidate of input.strips) {
    const { blend, strip, opening, dry, control } = candidate;
    if (control || 2 * dry < opening) continue;
    const current = best.get(blend);
    if (!current || dry > current.dry || (dry === current.dry && strip < current.strip)) {
      best.set(blend, candidate);
    }
  }

  const rows = ['blend,strip,dry'];
  for (const blend of [...best.keys()].sort()) {
    const { strip, dry } = best.get(blend);
    rows.push([csvField(blend), csvField(strip), dry].join(','));
  }
  return { 'drydown-shortlist.csv': rows.join('\n') + '\n' };
}
