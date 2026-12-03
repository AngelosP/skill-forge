export function convention(id, rule, readings) {
  return {
    id,
    rule,
    wrongReadings: Object.entries(readings).map(([name, wrong]) => ({ name, wrong })),
  };
}

const numbers = Array.from({ length: 90 }, (_, i) => i + 10);

export const codes = (r, prefix, count) => r.sample(numbers, count).map(n => `${prefix}-${n}`);
