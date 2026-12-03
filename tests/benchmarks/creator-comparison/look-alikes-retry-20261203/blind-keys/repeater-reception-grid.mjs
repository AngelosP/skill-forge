function csvField(text) {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function solve(input) {
  const roster = [...new Set(input.receivers)].sort();
  const bursts = new Map(roster.map(receiver => [receiver, new Set()]));
  for (const { receiver, burst } of input.captures) {
    bursts.get(receiver)?.add(burst);
  }

  const rows = ['receiver_a,receiver_b,shared'];
  for (let i = 0; i < roster.length; i++) {
    const a = roster[i];
    for (let j = i + 1; j < roster.length; j++) {
      const b = roster[j];
      const heardA = bursts.get(a);
      const heardB = bursts.get(b);
      const [smaller, larger] = heardA.size <= heardB.size ? [heardA, heardB] : [heardB, heardA];
      let shared = 0;
      for (const burst of smaller) {
        if (larger.has(burst)) shared++;
      }
      rows.push([csvField(a), csvField(b), shared].join(','));
    }
  }
  return { 'burst-overlap.csv': rows.join('\n') + '\n' };
}
