You wrote an evaluation suite for the Agent Skill `{{name}}` earlier. It is in `suite/` in the current working directory, and the skill is the folder `{{name}}/` (read it if you need to; never change it). An automatic checker found problems that must be fixed.

Work only inside the current working directory, with file reading and writing tools only. Do not run anything and do not ask questions.

The working directory is the folder that `.` refers to. Give every path relative to it, as in `suite/evals.json`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

# Problems found

{{problems}}

# The folders

The folders under `suite/` already exist, and your tools cannot make new ones. Trigger-case fixture files sit directly in `suite/fixtures/`. Each execution case has its own pair:

{{slots}}

# What to do

- Fix every problem above by editing `suite/evals.json`, `suite/fixtures/` and `suite/reference/` in place.
- Change nothing else. Keep every case, id and prompt the checker did not object to.
- The rules are unchanged:
  - Every assertion must FAIL on the untouched fixture and PASS on the fixture with the files of its reference folder laid over it.
  - The skill's steps decide what a correct run produces. When a check and its reference disagree, work out the output by following those steps on the fixture, and correct whichever of the two differs from it.
  - Reference files sit at the paths the assertions read, relative to the workspace root, and do not repeat unchanged fixture files.
  - Every execution fixture folder holds at least one file.
  - Prompts never name the skill, say "skill" or start with a slash.
  - Ids are 1 to 64 characters: lowercase letters, digits, `-` or `_`, starting with a letter or digit, and never `con`, `prn`, `aux`, `nul`, `com0` to `com9` or `lpt0` to `lpt9` (Windows reserves those names).
  - Paths are relative, use `/` and contain no `..`.
- If a case cannot be repaired, replace it with a different case of the same kind instead of deleting it, so the counts stay as they were.

Reply with one or two sentences saying what you changed.
