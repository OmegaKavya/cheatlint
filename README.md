# cheatlint

Checks if your quiz is sending the right answers to the browser before anyone has answered.

## Why I built it

I made a learning platform with quizzes. For about seven months, it sent every question to the browser with the right
answer inside. The page never showed it, so I never noticed. But anyone who opened the developer tools could read the
whole answer key.

It is an easy mistake: you send the question object and forget that `answer` is part of it. I had wanted a tool that
catches this for a long time, but it always stayed on my list of things to build. In December I finally made it.

## Try it

cheatlint is a command you run in the terminal. You need Node 20 or later and Google Chrome. Install it once:

```
npm install -g github:OmegaKavya/cheatlint
```

Or run it without installing, with `npx github:OmegaKavya/cheatlint` in place of `cheatlint` below.

Write down a few of your questions and their answers in `answers.json`:

```json
[
  { "question": "What is 7 x 8?", "options": ["54", "56", "63", "64"], "answer": "56" }
]
```

Start your quiz, then run:

```
cheatlint http://localhost:3000/quiz --click "Start quiz" --answers answers.json
```

It opens the quiz like a student would, answers nothing, and looks through everything the browser received. If the
answers are in there, it tells you where:

```
LEAK: the right answers were sent before anything was submitted.

  GET /api/quiz-data/os
    quiz.questions[*].answer
    the right answer (8 of 8 questions)
```

Give it at least 10 questions if you can. With only a few, a match could be luck.

It also works on live quizzes, on saved API replies and inside your own tests. See [more ways to use it](docs/usage.md).

## Check every change on GitHub

Add this to a workflow after the step that starts your quiz. If a change ever leaks the answers, the build fails.

```yaml
- uses: OmegaKavya/cheatlint@v0.1.0
  with:
    quiz: http://localhost:3000/quiz
    answers: answers.json
    steps: click Start quiz
```

There is a [full workflow to copy](docs/usage.md#in-github-actions).

## Can you trust it?

I tried it on 20 open-source quiz apps, and 6 of them were leaking their answers.

I also tested it on 102 small quizzes it had never seen, many with the answers hidden on purpose: encoded, hashed or
reversed. It found about half of those leaks (31 of 59) and never blamed a safe quiz (0 of 43). I have fixed what it
missed since then.

So if it says "leak", take it seriously. If it finds nothing, that is a good sign, but not a promise. It cannot see
through real encryption, and it only checks what arrives before the first answer. The full list is in
[what it can and cannot find](docs/limits.md).

Use it only on quizzes you own. If it misses a leak in yours, please open an issue.
