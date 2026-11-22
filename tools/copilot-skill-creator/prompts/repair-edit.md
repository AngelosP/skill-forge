You edited the Agent Skill `{{name}}` earlier. It is the folder `{{name}}/` in the current working directory, as you left it. An automatic checker found problems that must be fixed.

Work only inside the current working directory, with file reading and writing tools only. Do not run anything and do not ask questions.

The working directory is the folder that `.` refers to. Give every path relative to it, as in `{{name}}/SKILL.md`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

# Problems found

{{problems}}

# What to do

- Fix every problem above by editing the files in `{{name}}/` in place.
- Change nothing else. Keep the change you were asked to make, and keep the skill's purpose, structure and wording wherever the checker did not object.
- Keep the frontmatter `name: {{name}}` and a one-line, double-quoted `description` of at most 1024 characters. Every file in `references/`, `assets/` or `scripts/` must exist and be linked from SKILL.md with a relative Markdown link.
- Your tools can create a file but not a folder, and cannot delete or rename a file. Put a new file in a folder that already exists inside `{{name}}/`, such as `{{name}}/references/`; a file written outside `{{name}}/` is discarded.
- Do not rename the folder.
- If your fix changes anything that `changes.md`, in the working directory root, describes, update it.

For reference, this is the change the user asked for:

{{change}}

When the files are fixed, reply with one or two sentences saying what you changed.
