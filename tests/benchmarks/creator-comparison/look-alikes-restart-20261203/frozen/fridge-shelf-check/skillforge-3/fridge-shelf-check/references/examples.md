# Evidence for the rules

Open this only if a rule seems doubtful.

- Ex1 (today 12): Lettuce age 3 removed, Bananas age 2 kept; Yoghurt useBy 12 kept, Milk useBy 11 removed. Fixes the 3-day threshold and "useBy == today stays".
- Ex2 (today 30): Pears age 4 removed, Apples age 2 kept, Carrots age 0 kept; Hummus useBy 30 kept; Soup (24), Bread (25), Pears (26) removed in addedDay order.
- Ex3 (today 7): Kale age 3 removed; Plums age 2 kept; Rice salad (added 1, useBy 9) kept despite being old; Eggs useBy 6 removed. Eggs and Kale both added day 4: Eggs first (alphabetical tie-break).
- Remove order = addedDay ascending, then name; keep order = input order, as all three examples show.
