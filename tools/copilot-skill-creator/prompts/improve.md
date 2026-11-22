You are improving an existing Agent Skill for GitHub Copilot. The skill is the folder `{{name}}/` in the current working directory. Change only what the request below needs.

Work only inside the current working directory, with file reading and writing tools only. Do not run anything and do not ask questions.

The working directory is the folder that `.` refers to. Give every path relative to it, as in `{{name}}/SKILL.md`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

Read `{{name}}/SKILL.md`, and the files it links to that the request concerns, before you change anything.

# Requested change

{{change}}

# Context the user supplied (may be "none")

{{context}}

# Rules

- Edit the files in `{{name}}/` in place. Keep the folder name and the frontmatter `name: {{name}}`.
- Keep the frontmatter fields the skill already has. If you change `description`, keep it on one line, wrapped in double quotes, at most 1024 characters.
- Leave alone every line the request does not concern. Do not reformat, reorder or reword unrelated text.
- Your tools can create a file but not a folder, and cannot delete or rename a file. Put a new file in a folder that already exists inside `{{name}}/`, such as `{{name}}/references/`; a file written outside `{{name}}/` is discarded. If the change needs a file deleted or renamed, leave it as it is and say so in `changes.md`.
- Every file in `references/`, `assets/` or `scripts/` must exist and be linked from SKILL.md with a relative Markdown link. Link any file you add.
- Do not add tests, an `evals` folder, a README or a changelog.
- Put no secrets, user names or absolute local paths in any file.

# Finish

Write `changes.md` in the working directory root, not in the skill folder: one bullet per change you made and why. If the request needed no change, write one bullet saying so.

Then reply with one or two sentences.
