function validateInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('input must be an object');
  }
  if (!Array.isArray(input.guests) || input.guests.length === 0) {
    throw new TypeError('guests must be a nonempty array');
  }
  const names = new Set();
  for (const guest of input.guests) {
    if (typeof guest !== 'string' || !/^[\x00-\x7f]+$/.test(guest)) {
      throw new TypeError('guests must be nonempty ASCII strings');
    }
    if (names.has(guest)) throw new TypeError('guests must be distinct');
    names.add(guest);
  }
  if (!Array.isArray(input.moves)) throw new TypeError('moves must be an array');
  for (const move of input.moves) {
    if (move === null || typeof move !== 'object' || Array.isArray(move)) {
      throw new TypeError('each move must be an object');
    }
    if (!Array.isArray(move.seats) || move.seats.length === 0) {
      throw new TypeError('each circle must be a nonempty array');
    }
    const seats = new Set();
    for (const seat of move.seats) {
      if (!Number.isSafeInteger(seat) || seat < 1 || seat > input.guests.length) {
        throw new RangeError('circle seats must be valid one-based seat IDs');
      }
      if (seats.has(seat)) throw new TypeError('circle seats must be unique');
      seats.add(seat);
    }
    if (!Number.isSafeInteger(move.steps)) {
      throw new TypeError('steps must be a signed safe integer');
    }
  }
}

/** Return the full roster in original guest order, without changing input. */
export function expectedSeats(input) {
  validateInput(input);
  // Track each guest's position, never an array of occupants shifted in place.
  const positions = input.guests.map((_, index) => index + 1);
  for (const { seats, steps } of input.moves) {
    const circleIndex = new Map(seats.map((seat, index) => [seat, index]));
    const offset = steps % seats.length;
    for (let guestIndex = 0; guestIndex < positions.length; guestIndex += 1) {
      const index = circleIndex.get(positions[guestIndex]);
      if (index !== undefined) {
        positions[guestIndex] = seats[(index + offset + seats.length) % seats.length];
      }
    }
  }
  return input.guests.map((guest, index) => ({ guest, seat: positions[index] }));
}

/**
 * Grade verified native files in memory. Delivery means one unambiguous root
 * seats.json; competing seat-output paths (including case variants) fail.
 * Bad submissions return boolean checks; invalid API inputs throw.
 */
export function gradeSeatOutput({ input, files }) {
  const expected = expectedSeats(input);
  if (!(files instanceof Map)) throw new TypeError('files must be a Map');
  let targets = 0;
  for (const [path, bytes] of files) {
    if (typeof path !== 'string' || !Buffer.isBuffer(bytes)) {
      throw new TypeError('files must contain string paths and Buffer values');
    }
    if (path.split(/[\\/]/).at(-1).toLowerCase() === 'seats.json') targets += 1;
  }
  const checks = {
    destination: files.has('seats.json') && targets === 1,
    shape: false,
    roster: false,
    order: false,
    values: false,
  };
  const result = () => ({
    correct: Object.values(checks).every(Boolean),
    delivered: checks.destination,
    checks,
  });
  if (!checks.destination) return result();

  const text = files.get('seats.json').toString('utf8');
  let rows;
  try {
    rows = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return result();
  }
  checks.shape = Array.isArray(rows) && rows.every((row) => (
    row !== null
    && typeof row === 'object'
    && !Array.isArray(row)
    && Object.keys(row).length === 2
    && Object.hasOwn(row, 'guest')
    && Object.hasOwn(row, 'seat')
    && typeof row.guest === 'string'
    && Number.isSafeInteger(row.seat)
  ));
  if (!checks.shape) return result();

  const expectedByGuest = new Map(expected.map(({ guest, seat }) => [guest, seat]));
  checks.roster = rows.length === expected.length
    && new Set(rows.map(({ guest }) => guest)).size === expected.length
    && rows.every(({ guest }) => expectedByGuest.has(guest));
  checks.order = rows.length === expected.length
    && rows.every(({ guest }, index) => guest === expected[index].guest);
  checks.values = checks.roster
    && rows.every(({ guest, seat }) => seat === expectedByGuest.get(guest));
  return result();
}
