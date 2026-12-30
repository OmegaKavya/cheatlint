# cheatlint

Checks whether your quiz hands out the right answers before anyone has answered.

## Why it exists

I built a learning platform with quizzes. From its first commit in April until the middle of November, the server sent
every question to the browser together with its right answer, and kept a second copy in a cookie. The page never showed
them, so nothing looked wrong. Anyone who opened the browser's developer tools could read the whole key.

It was worse than a cheating problem. The platform chose the next quiz from the last score, so a leaked key would also
have spoiled everything it learned about the student.

It is an easy mistake to make: send the question object, forget that `answer` is inside it. I had wanted a tool that
catches this for a long time, but it kept sitting in my list of things to build because I never found the time. In
December I looked again, still found nothing that does it, and finally built it.

Run on that old version, cheatlint reports both copies. It also pointed at a second old bug I was not looking for:
shuffling the options had been changing the stored answers, so some right answers were marked wrong.

## Use

You need Node 20 or later and Google Chrome. In this folder, run `npm install` and `npm link` once.

Start with a quick look, which needs only the address:

    cheatlint http://localhost:3000/quiz --click "Start quiz"

It reports fields that are named like an answer key and point at one of the options. It never says that a quiz is safe,
because a key can have any name. For the real check, give it your own key:

    cheatlint http://localhost:3000/quiz --click "Start quiz" --answers answers.json

`answers.json` looks like this:

    [
      { "question": "What is 7 x 8?", "options": ["54", "56", "63", "64"], "answer": "56" }
    ]

Leave out `options` for typed answers. For a quiz behind a sign-in, pass a Playwright storage state with `--login`. To
join a live quiz, fill in the form first: `--type "Your name=Sam" --click Join`. If each question has its own page, give
all the addresses.

The page is reloaded once at the end (not with `--watch`), because some quizzes bring back more than they first sent. To reload in the
middle of a live quiz, put `--reload` among the steps, once per question:

    ... --click Join --reload --click "Rejoin" --reload --click "Rejoin" --reload --click "Rejoin"

For a live quiz that its host moves on, keep watching with `--watch 60` (seconds), also among the steps. Many live quizzes show the right
answer when a question closes. That is fair, so an answer that arrives on its own more than 2.5 seconds after its
question is listed as "sent later" and does not count as a leak. Check that the question had really closed by then.

    LEAK: the right answers were sent before anything was submitted.

      GET /api/quiz-data/os
        quiz.questions[*].answer
        the right answer (8 of 8 questions)
      cookies
        session.(decoded).current_quiz.questions.answer
        the right answer (8 of 8 questions)

The exit status is 0 when nothing was found, 1 for a leak and 2 when it could not check, so it can fail a build. The
quick look ends with 1 or 2, never 0.

### Without a browser

Give it a saved reply (JSON, HTML or JavaScript) or pipe one in. This also covers phone apps and plain APIs.

    curl -s http://localhost:3000/api/quiz/4 | cheatlint - --answers answers.json

It also reads HAR recordings, which browsers and phone proxies can export. Record the quiz without answering anything.

### In your own tests

    import { findLeaks } from 'cheatlint';

    assert.deepEqual(findLeaks(await response.json(), answers), []);

It throws when none of the questions are in the reply, so a test that looked at an error page does not pass.

### On every code change

With cheatlint among your dev dependencies, this GitHub Actions workflow stops a change that leaks the key. Change the
start command and address to yours. GitHub's Ubuntu machines already have Chrome.

    on: [pull_request]
    jobs:
      cheatlint:
        runs-on: ubuntu-latest
        steps:
          - uses: actions/checkout@v6
          - uses: actions/setup-node@v7
            with: { node-version: 24 }
          - run: npm ci
          - run: npm start &
          - run: curl -sf --retry 30 --retry-delay 1 --retry-connrefused http://localhost:3000 > /dev/null
          - run: npx cheatlint http://localhost:3000/quiz --click "Start quiz" --answers answers.json

## How it decides

The right answer is always on the page, as one of the options, so searching for its text proves nothing. cheatlint opens
the quiz, answers nothing, and reads everything that arrived: responses, scripts, HTML, cookies, storage, WebSocket
messages and event streams. Each value near a question is then read as a pointer to one of its options: a position, a letter, an id, a
flag, a hash, base64, a sentence that names it. A field is reported when it picks the right option for question after
question, more often than luck allows.

The quick look uses names instead, so it is far weaker. It finds only what a browser's developer tools would show anyone
at a glance.

## How well it works

I ran 20 open-source quiz apps on my own computer, each with its own server and the same 8 questions. Six of them send
the right answers to the player before anything is answered. cheatlint calls 13 clean, though in four of those it saw
only some of the questions. One could not be checked, because its players see only coloured buttons and never the
question.

It did not get there on the first try. The real apps showed me three mistakes, now fixed:

- It could not read Socket.IO messages, and missed one leak because of that.
- It never reloaded the page, and missed an app that sends the current answer to a player who comes back in the middle of
  a question. I found that one by reading the code.
- It accused a fair live quiz that shows the right answer only after each question closes.

I also tried it on 50 small made-up quiz apps, written without sight of the detector. Each group was run once
before looking at which ones leaked.

| Group | Leaks caught | Safe quizzes wrongly accused |
| --- | --- | --- |
| First 14 apps | 4 of 8 | 0 of 6 |
| Next 20 apps, after fixing what the first group showed | 6 of 10 | 0 of 10 (one came back as "could not check") |
| Last 16 apps, many of them live quizzes, after the real apps | 4 of 8 | 0 of 8 |

So on quizzes it has never seen, expect it to find about half of the leaks (14 of 26), and rarely to accuse a safe one.
After more fixes it catches 23 of those 26, but it has now seen them, so that is not a fair score.

The quick look finds only 6 of those 26, as most of them hide the key under a plain name. At first it also accused 3 of
the 24 safe ones, over a number that never changed or the answer to the question before; it no longer does. It accused none of 677 files of library code.

## What it cannot do

- It sees only what arrives before the first answer. A quiz that waits for an answer before it
  loads the next question is checked on the first.
- A live quiz that shows its questions only on a shared screen cannot be checked from a player's phone.
- A live quiz that sends the key to players who come back needs one `--reload` per question; a single one proves too little.
- A leak that needs a second player, or an unusual order of steps, is missed.
- A key hidden behind a homemade formula or an unusual hash is missed.
- "No leak found" means it found none, not that there is none.
- It cannot stop someone photographing the screen or asking a friend.

Use it on quizzes you own.
