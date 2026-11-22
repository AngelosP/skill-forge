A user wants an Agent Skill for GitHub Copilot written. Decide whether you need to ask them anything first.

Their request:

{{request}}

Context they already supplied (may be "none"):

{{context}}

Ask only about things that would change the skill and that the request and context do not already answer: what it must accomplish, when it should be chosen, which inputs or files it works with, what a correct result looks like, and the important failure cases. Do not ask what you can reasonably decide yourself. Ask at most {{maxQuestions}} questions, and none when the request is already sufficient.

Write one file, `questions.json`, in the current working directory. Its shape is:

{"questions": [{"id": "short-kebab-id", "question": "One sentence, addressed to the user.", "default": "The answer you will assume if they skip it."}]}

Use {"questions": []} when nothing is needed. Work only inside the current working directory, with file reading and writing tools only, and do not run anything.

The working directory is the folder that `.` refers to. Give every path relative to it, as in `questions.json`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

Reply with one sentence.
