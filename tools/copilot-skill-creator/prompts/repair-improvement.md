You improved the Agent Skill `{{name}}` earlier, from the failures of its tests. It is the folder `{{name}}/` in the current working directory, as you left it, and your `improvement.json` is beside it. An automatic checker found problems that must be fixed.

Work only inside the current working directory, with file reading and writing tools only. Do not run anything and do not ask questions.

The working directory is the folder that `.` refers to. Give every path relative to it, as in `{{name}}/SKILL.md`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

# Problems found

{{problems}}

# What to do

- Fix every problem above, in the files of `{{name}}/` or in `improvement.json`.
- Change nothing else. Keep the improvements you made wherever the checker did not object.
- Keep the frontmatter `name: {{name}}`, and keep the description exactly as it was before you started, which is:

{{description}}

- Your tools can create a file but not a folder, and cannot delete or rename a file. Put a new file in a folder that already exists inside `{{name}}/`, such as `{{name}}/references/`; a file written outside `{{name}}/` is discarded.
- Every file in `references/`, `assets/` or `scripts/` must exist and be linked from SKILL.md with a relative Markdown link.
- `improvement.json`, in the working directory root, keeps one `diagnosis` entry for each failing task and lists in `changes` every file you changed or added. If your fix changes the skill, update `changes`.

When the files are fixed, reply with one or two sentences saying what you changed.
