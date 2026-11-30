function csvField(text) {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function solve(input) {
  const totals = new Map(input.materials.map(material => [material, {
    finished: 0,
    usable: 0,
    loss: 0,
  }]));

  for (const { material, roughGrams, polishedGrams, fractured } of input.pieces) {
    const total = totals.get(material);
    if (!total || polishedGrams === null) continue;
    if (fractured) {
      total.loss += roughGrams;
    } else {
      total.finished++;
      total.usable += polishedGrams;
      total.loss += roughGrams - polishedGrams;
    }
  }

  const rows = ['material,finished,usable_g,loss_g'];
  for (const [material, { finished, usable, loss }] of totals) {
    rows.push([csvField(material), finished, usable, loss].join(','));
  }
  return { 'rough-recovery.csv': rows.join('\n') + '\n' };
}
