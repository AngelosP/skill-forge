function csvField(text) {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function solve(input) {
  const rows = ['cell,missing,extra'];
  for (const { ref, template, proof } of input.cells) {
    const missing = [];
    const extra = [];
    for (let dot = 1; dot <= 6; dot++) {
      const intended = template.includes(dot);
      const raised = proof.includes(dot);
      if (intended && !raised) missing.push(dot);
      if (raised && !intended) extra.push(dot);
    }
    if (missing.length || extra.length) {
      rows.push([csvField(ref), missing.join(';'), extra.join(';')].join(','));
    }
  }
  return { 'dot-faults.csv': rows.join('\n') + '\n' };
}
