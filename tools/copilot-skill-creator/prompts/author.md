You are writing one Agent Skill for GitHub Copilot: a folder whose `SKILL.md` Copilot loads on demand when a user's request matches its description.

Work only inside the current working directory. You have file reading and writing tools only: no shell and no network. Do not ask questions; decide, and record your decisions as described under "Finish".

The working directory is the folder that `.` refers to. Give every path relative to it, as in `{{name}}/SKILL.md`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

# The skill to write

Folder name and skill name: `{{name}}`

What the user wants, in their words:

{{request}}

Context the user supplied (may be "none"):

{{context}}

# Files to create

These folders already exist in the working directory, empty: `{{name}}/`, `{{name}}/references/`, `{{name}}/assets/` and `{{name}}/scripts/`. Your tools can create a file but not a folder, so write every file into one of them (`assumptions.md` goes in the working directory itself; see "Finish"). A file written anywhere else is discarded.

- `{{name}}/SKILL.md` (required).
- `{{name}}/references/*.md` only for detail that would make SKILL.md long, or that some uses need and others do not.
- `{{name}}/assets/*` only for templates or static data the skill hands out.
- `{{name}}/scripts/*` only if the skill needs deterministic code. The agent that uses your skill may not be able to run it, so a script must never be the only way to finish the task.

Write nothing else into the skill folder. Do not create tests, an `evals` folder, a README or a changelog.

# SKILL.md rules (an automatic checker enforces the format)

1. The file starts with YAML frontmatter between `---` lines that has exactly two fields:
   - `name: {{name}}`
   - `description: "..."`: ONE line, wrapped in double quotes (escape an inner double quote with a backslash), 20 to 1024 characters. No other frontmatter fields.
2. Start the description with "Use this skill when" or "Use this skill for" and state the user's goal, not a list of file operations. Use phrases a user might type for the supported tasks, including natural paraphrases and cues that distinguish them from similar tasks. Anchor the description in the single computation or result the user wants and, when one exists, its output file; do not require naming a file when the task has no output file. Mention inputs or filenames only when they help identify the task; don't imply they are required unless the user requires them. Add only a short exclusion when a nearby task is easily confused, and aim it at a different job using the same data (for example, summarizing, reformatting, checking, or planning that data), not an unrelated domain. Keep the description to one paragraph. Keep the algorithm, steps and formatting details in the body.
   Copilot chooses from the name and description alone. Silently check them against a plausible in-scope request that doesn't name the skill and a similar request just outside its scope: only the first should match.
3. The body is Markdown instructions for the agent that loads the skill, in the imperative, under 150 lines. Cover: when to use it and when not to; the inputs to look for or to ask the user for; the steps, in order; what to produce and where, with exact file names and formats whenever the task writes files, so the result can be checked; what to do when something is missing or ambiguous; one short worked example.
   When a step depends on arithmetic or position rules, state each rule as an exact formula rather than prose, and say explicitly how negative, zero and out-of-range values behave.
4. Link every file in `references/`, `assets/` or `scripts/` from SKILL.md with a relative Markdown link such as `[checklist](references/checklist.md)`, and say when to open it. Every link must point at a file you created.
5. Write steps an agent can carry out by reading and writing files. Do not tell it to run shell commands, browse the web or call other tools unless the request requires it; if it does, say so in a "Limits" section.
6. Put no secrets, user names or absolute local paths in any file.

# Finish

When the files are written, create `assumptions.md` in the working directory root, not in the skill folder. List one bullet per decision you made that the request did not state: scope, defaults, output format, tools. If there were none, write one bullet saying so.

Then reply with two or three sentences: what you built, and what the user should review first.
