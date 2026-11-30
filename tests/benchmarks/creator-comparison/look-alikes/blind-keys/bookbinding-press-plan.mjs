function csvCell(value) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function solve(input) {
  const presses = input.presses.map(({ press, spanCm, hours }) => ({
    press,
    spanCm,
    remaining: hours,
  }));
  const schedule = input.blocks.map((block, index) => ({ block, index }));
  schedule.sort((a, b) => Number(b.block.rush) - Number(a.block.rush) || a.block.ticket - b.block.ticket);

  const rows = new Array(schedule.length);
  for (const { block, index } of schedule) {
    const ref = csvCell(block.ref);
    if (!block.inkDry) {
      rows[index] = `${ref},,0,wet`;
      continue;
    }

    const width = block.widthCm + (block.interleaved ? 2 : 0);
    const hours = (block.paste === 'pva' ? 2 : 4) + (block.interleaved ? 1 : 0);
    let fitsWidth = false;
    let selected;
    for (const press of presses) {
      if (press.spanCm < width) continue;
      fitsWidth = true;
      if (press.remaining >= hours && (!selected || press.spanCm < selected.spanCm)) {
        selected = press;
      }
    }

    if (!selected) {
      rows[index] = `${ref},,0,${fitsWidth ? 'time' : 'width'}`;
      continue;
    }
    selected.remaining -= hours;
    rows[index] = `${ref},${csvCell(selected.press)},${hours},`;
  }

  const remainingHours = Object.fromEntries(presses.map(({ press, remaining }) => [press, remaining]));
  return {
    'press-placement.csv': ['ref,press,hours,hold', ...rows].join('\n') + '\n',
    'press-hours.json': JSON.stringify(remainingHours, null, 2) + '\n',
  };
}
