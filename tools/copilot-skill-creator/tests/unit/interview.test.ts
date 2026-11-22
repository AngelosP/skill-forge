import { describe, expect, it } from "vitest";
import { askQuestions, parseQuestions, type Question } from "../../src/authoring/interview.ts";

const listed = (count: number) => ({
  questions: Array.from({ length: count }, (_, index) => ({
    question: `Question ${index + 1}?`,
    default: `Default ${index + 1}.`,
  })),
});

describe("parseQuestions", () => {
  it("keeps each question and default, and numbers the ones that have no id", () => {
    const text = JSON.stringify({
      questions: [
        { id: "scope", question: "Which APIs?", default: "Public ones." },
        { question: "Which language?", default: "TypeScript." },
      ],
    });

    expect(parseQuestions(text, 4)).toEqual({
      questions: [
        { id: "scope", question: "Which APIs?", default: "Public ones." },
        { id: "question-2", question: "Which language?", default: "TypeScript." },
      ],
      warnings: [],
    });
  });

  it("ignores keys it does not know about, at the top and in each question", () => {
    const text = JSON.stringify({
      note: "extra",
      questions: [{ question: "Q?", default: "D.", why: "extra" }],
    });

    expect(parseQuestions(text, 4)).toEqual({
      questions: [{ id: "question-1", question: "Q?", default: "D." }],
      warnings: [],
    });
  });

  it("accepts an empty list", () => {
    expect(parseQuestions('{"questions": []}', 4)).toEqual({ questions: [], warnings: [] });
  });

  it("says when the file is not JSON, and asks nothing", () => {
    const plan = parseQuestions("Sure, here you go", 4);

    expect(plan.questions).toEqual([]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toMatch(/^questions\.json is not valid JSON \(.+\)\.$/);
  });

  it.each([
    ["a list that is not a list", '{"questions": "none"}', "questions"],
    ["no list at all", "{}", "questions"],
    ["a missing default", '{"questions": [{"question": "Q?"}]}', "questions.0.default"],
    [
      "an empty question",
      '{"questions": [{"question": "", "default": "d"}]}',
      "questions.0.question",
    ],
    [
      "an over-long question",
      JSON.stringify({ questions: [{ question: "q".repeat(501), default: "d" }] }),
      "questions.0.question",
    ],
    [
      "an over-long default",
      JSON.stringify({ questions: [{ question: "q", default: "d".repeat(501) }] }),
      "questions.0.default",
    ],
    [
      "an empty id",
      '{"questions": [{"id": "", "question": "Q?", "default": "d"}]}',
      "questions.0.id",
    ],
    [
      "an over-long id",
      JSON.stringify({ questions: [{ id: "i".repeat(65), question: "Q?", default: "d" }] }),
      "questions.0.id",
    ],
    ["far too many questions", JSON.stringify(listed(21)), "questions"],
  ])("says where the file goes wrong, for %s, and asks nothing", (_label, text, place) => {
    const plan = parseQuestions(text, 4);

    expect(plan.questions).toEqual([]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toMatch(
      new RegExp(
        `^questions\\.json does not have the expected shape at ${place.replace(/\./g, "\\.")}: .+\\.$`,
      ),
    );
  });

  it.each(["[]", "null", "42"])(
    "says the shape is wrong, without naming a place, when the file holds %s",
    (text) => {
      const plan = parseQuestions(text, 4);

      expect(plan.questions).toEqual([]);
      expect(plan.warnings[0]).toMatch(/^questions\.json does not have the expected shape: .+\.$/);
    },
  );

  it("accepts the longest question, default and id that are allowed, and 20 questions", () => {
    const text = JSON.stringify({
      questions: [
        { id: "i".repeat(64), question: "q".repeat(500), default: "d".repeat(500) },
        ...listed(19).questions,
      ],
    });

    const plan = parseQuestions(text, 4);

    expect(plan.questions).toHaveLength(4);
    expect(plan.questions[0]?.id).toBe("i".repeat(64));
    expect(plan.warnings).toEqual(["The model listed 20 questions; only the first 4 are asked."]);
  });

  it("keeps only the first few when the model lists more than the maximum, and says so", () => {
    const plan = parseQuestions(JSON.stringify(listed(3)), 2);

    expect(plan.questions.map((item) => item.question)).toEqual(["Question 1?", "Question 2?"]);
    expect(plan.warnings).toEqual(["The model listed 3 questions; only the first 2 are asked."]);
  });

  it("is quiet when the model lists exactly the maximum", () => {
    const plan = parseQuestions(JSON.stringify(listed(2)), 2);

    expect(plan.questions).toHaveLength(2);
    expect(plan.warnings).toEqual([]);
  });
});

const question = (number: number): Question => ({
  id: `q${number}`,
  question: `Question ${number}?`,
  default: `Default ${number}.`,
});

/** An `AskIo` that reads from `lines` (null is the end of the input) and records what it was given. */
function scripted(lines: (string | null)[]) {
  const shown: string[] = [];
  const asked: string[] = [];
  const queue = [...lines];
  return {
    shown,
    asked,
    io: {
      show: (text: string) => {
        shown.push(text);
      },
      ask: async (prompt: string) => {
        asked.push(prompt);
        return queue.shift() ?? null;
      },
    },
  };
}

describe("askQuestions", () => {
  it("shows each question with its default, then reads one line for it", async () => {
    const { io, shown, asked } = scripted(["Public ones.", "Python"]);

    const result = await askQuestions([question(1), question(2)], io);

    expect(shown).toEqual([
      "\nQuestion 1 of 2: Question 1?\n  Press Enter to assume: Default 1.\n",
      "\nQuestion 2 of 2: Question 2?\n  Press Enter to assume: Default 2.\n",
    ]);
    expect(asked).toEqual(["> ", "> "]);
    expect(result).toEqual({
      answers: [
        { question: "Question 1?", answer: "Public ones.", assumed: false },
        { question: "Question 2?", answer: "Python", assumed: false },
      ],
      warnings: [],
    });
  });

  it("takes the model's default, marked as assumed, for an empty line or only spaces", async () => {
    const { io } = scripted(["", "   "]);

    const result = await askQuestions([question(1), question(2)], io);

    expect(result.answers).toEqual([
      { question: "Question 1?", answer: "Default 1.", assumed: true },
      { question: "Question 2?", answer: "Default 2.", assumed: true },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("trims what was typed", async () => {
    const { io } = scripted(["  yes  "]);

    const result = await askQuestions([question(1)], io);

    expect(result.answers).toEqual([{ question: "Question 1?", answer: "yes", assumed: false }]);
  });

  it("assumes the rest when the input ends, shows every question, and stops reading", async () => {
    const { io, shown, asked } = scripted(["typed", null]);

    const result = await askQuestions([question(1), question(2), question(3)], io);

    expect(asked).toHaveLength(2);
    expect(shown).toHaveLength(3);
    expect(result.answers.map((item) => [item.answer, item.assumed])).toEqual([
      ["typed", false],
      ["Default 2.", true],
      ["Default 3.", true],
    ]);
    expect(result.warnings).toEqual([
      "The input ended before every question was answered; the rest were assumed.",
    ]);
  });

  it("does not warn about the input ending when every question was answered", async () => {
    const { io } = scripted(["a", "b"]);

    const result = await askQuestions([question(1), question(2)], io);

    expect(result.warnings).toEqual([]);
  });

  it("asks nothing, and has nothing to warn about, when there are no questions", async () => {
    const { io, shown, asked } = scripted([]);

    expect(await askQuestions([], io)).toEqual({ answers: [], warnings: [] });
    expect(shown).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("cuts an answer over 2000 characters and says which one, but not one at the limit", async () => {
    const { io } = scripted(["ok", "x".repeat(2001), "y".repeat(2000)]);

    const result = await askQuestions([question(1), question(2), question(3)], io);

    expect(result.answers[1]?.answer).toBe("x".repeat(2000));
    expect(result.answers[2]?.answer).toBe("y".repeat(2000));
    expect(result.warnings).toEqual(["The answer to question 2 was cut to 2000 characters."]);
  });

  it("shows a question on one line, with control characters made visible", async () => {
    const { io, shown } = scripted(["fine"]);
    const odd: Question = {
      id: "odd",
      question: "Line one\nLine two \u001b[2J",
      default: "A\nB",
    };

    await askQuestions([odd], io);

    expect(shown[0]).toBe(
      "\nQuestion 1 of 1: Line one Line two \\u{1b}[2J\n  Press Enter to assume: A B\n",
    );
  });
});
