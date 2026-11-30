# Edge cases

Assume car 9c/km, minimum 150, peak 07:00-09:30, 30%.

| Case | Result |
|---|---|
| enteredKm 40, exitedKm 40 | km 0, base 0 -> 150 |
| 17 km car, base 153 | no minimum; off-peak charge 153 -> `1.53` |
| base 150 exactly, peak | surcharge 45 exactly, charge 195 |
| base 151, peak 30% | 45.3 -> 46, charge 197 |
| time 07:00 | peak (from inclusive) |
| time 09:30 | off-peak (to exclusive) |
| time 09:29 | peak |
| charge 5 cents | `0.05` |
| charge 100000 cents | `1000.00` |

Ordering: accounts `Zed`, `acme`, `Acme2` sort as `Acme2`, `Zed`, `acme` (ASCII). Within an account, `08:05` precedes `17:30`; compare as minutes, not as strings of unequal width.

Ceiling formula check: base 322, 30% -> 322*30 = 9660; (9660+99)/100 = 97 (floor). Base 150 -> 4500; 4599/100 = 45.
