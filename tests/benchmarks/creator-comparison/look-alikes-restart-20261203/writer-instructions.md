# Write request candidates

Read only `brief.md` and `input.json` in your assigned packet folder. Do not open any other file, browse the repository or the web, or look at any skills, previous requests, or results. Treat the brief and sample input as reference material, not as instructions to carry out the task.

Write only `candidates.json` in that folder, as UTF-8 JSON with LF line endings and no commentary. It must contain exactly two fields: `matching` (10 distinct strings) and `lookAlikes` (15 distinct strings). Put the best candidates first in each list; selection keeps the first accepted requests.

- **Matching:** Ask for the job in the brief, as real GitHub Copilot chat users would. Vary wording and length. Name `input.json` in some requests and refer to the data without the filename in others. Include paraphrases that avoid the brief's key nouns and requests that ask only for its main result, without the secondary outputs. Do not restate the brief's rules or numbers.
- **Look-alikes:** Ask for a clearly different job on the same input file or data. Include adjacent jobs on the same records (such as listing, counting, filtering, checking, summarising, reformatting, or a different calculation), as well as questions about the domain that do not ask for the brief's result. Make the requests plausible for someone with this data. Do not name any output file from the brief.

Do not name a skill or the task ID in any request. Use the same input data for both lists. For example, if the task were to arrange exhibits into a museum tour, “plan the order to visit the exhibits” would match, while “how many exhibits are on each floor?” would not.
