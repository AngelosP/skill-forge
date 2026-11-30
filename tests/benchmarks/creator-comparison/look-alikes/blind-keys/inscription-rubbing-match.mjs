export function solve(input) {
  const recordsByMark = new Map();
  for (const { record, mark, lines, verified } of input.entries) {
    if (!verified) continue;
    if (!recordsByMark.has(mark)) recordsByMark.set(mark, new Map());
    const recordsByLineCount = recordsByMark.get(mark);
    const best = recordsByLineCount.get(lines);
    if (best === undefined || record < best) recordsByLineCount.set(lines, record);
  }
  const links = input.rubbings.map(({ sheet, mark, lines }) => ({
    sheet,
    record: recordsByMark.get(mark)?.get(lines) ?? null,
  }));
  return { 'impression-links.json': JSON.stringify(links, null, 2) + '\n' };
}
