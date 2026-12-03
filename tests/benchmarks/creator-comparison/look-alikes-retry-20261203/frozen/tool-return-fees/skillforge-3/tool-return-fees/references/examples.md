# Checked examples

## Cap per tool and ties

Records (tool, member, outDay, dueDays, backDay):
- strimmer, Kemal, 20, 3, 26 -> due 23, late 3, fee 3
- lawn mower, Farah, 18, 3, 30 -> due 21, late 9, fee 5 (capped)
- socket set, Kemal, 19, 7, 30 -> due 26, late 4, fee 4
- drill, Hattie, 21, 7, 26 -> due 28, not late
- ladder, Brigid, 15, 7, 25 -> due 22, late 3, fee 3
- wallpaper steamer, Brigid, 16, 7, 25 -> due 23, late 2, fee 2

Kemal 2 tools, 7. Brigid 2 tools, 5. Farah 1 tool, 5. Hattie has none, so is omitted.
Brigid and Farah tie on fee 5, so name order puts Brigid first.

```csv
member,late_tools,fee
Kemal,2,7
Brigid,2,5
Farah,1,5
```

## Tie with different tool counts

Jules has 2 late tools, fee 1+1 = 2; Eamon has 1 late tool, fee 2; Ines has 1 late tool (3 days late), and her other tool is exactly on time (not counted).
Ties are broken by name, not tool count:

```csv
member,late_tools,fee
Ines,1,3
Eamon,1,2
Jules,2,2
```
