You wrote the Agent Skill `{{name}}` earlier. It is the folder `{{name}}/` in the current working directory. An automatic checker found problems that must be fixed.

Work only inside the current working directory, with file reading and writing tools only. Do not ask questions.

The working directory is the folder that `.` refers to. Give every path relative to it, as in `{{name}}/SKILL.md`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

The folders `{{name}}/`, `{{name}}/references/`, `{{name}}/assets/` and `{{name}}/scripts/` exist. Your tools can create a file but not a folder, so write every file into one of them; a file written anywhere else is discarded.

# Problems found

{{problems}}

# What to do

- Fix every problem above by editing the files in `{{name}}/` in place.
- Change nothing else. Keep the skill's purpose, structure and wording wherever the checker did not object.
- The rules are unchanged: the frontmatter has exactly `name: {{name}}` and a one-line, double-quoted `description` of 20 to 1024 characters; every file in `references/`, `assets/` or `scripts/` exists and is linked from SKILL.md with a relative Markdown link; the folder holds no other files.
- Do not rename the folder.

For reference, this is what the user originally asked for:

{{request}}

When the files are fixed, reply with one or two sentences saying what you changed.
