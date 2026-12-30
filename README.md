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

I also tried it on 102 small made-up quiz apps, written without sight of the detector. Each group was run once before
looking at which ones leaked. For the last group, the task was to hide the key in ways I would not have thought of.

| Group | Leaks caught | Safe quizzes wrongly accused |
| --- | --- | --- |
| First 14 apps | 4 of 8 | 0 of 6 |
| Next 20 | 6 of 10 | 0 of 10 (one came back as "could not check") |
| Next 16, many of them live quizzes | 4 of 8 | 0 of 8 |
| Next 32, after a rebuild | 9 of 20 | 0 of 12 |
| Last 20 | 8 of 13 | 0 of 7 |

So when a key is hidden on purpose, expect it to find about half (31 of 59). It accused none of the 43 safe quizzes. After
each group I fixed what it had missed, so it now finds most of them, but it has seen them, and that is not a fair score.
Most real leaks are simpler: a field sent by mistake, as in the six real apps above.

`npm run grid` puts the parts of the list below together in 23,335 ways and checks that each one is caught, and that the
same quiz with another key is not accused. That guards against breaking something. It cannot show what I did not think of.

The quick look is much weaker. It found only 6 of the first 26 leaks, as most of them hide the key under a plain name. It
also accused 4 of the 43 safe quizzes at first; the causes are fixed.

## What it looks for

A leak has to fit every line here. One that does and is missed is a bug, so please report it.

- **How the key is written.** The text, position, letter or id of the right option, or of all the wrong ones. A yes or no for
  each option. A sentence that names it. For typed answers, the answer or a pattern that accepts it. Any of these in base64,
  hex, URL encoding, character codes, ROT13 or backwards, or two of those on top of each other. A common hash of it (MD5,
  SHA, CRC-32, FNV-1a, djb2, hashCode), also with a salt or question id that is sent too.
- **Or a mark on the options:** a flag, class, attribute or comment that only the right one has or lacks, the lowest or
  highest number, or always the same place in the list.
- **How it is attached.** Inside the question, in a list beside it or in another reply, in the same or reverse order, by id,
  number or text, or in one text for the whole quiz, such as "BADC".
- **Where it is.** JSON, XML, CSV, scripts, HTML, response headers, WebSocket text messages, event streams, frames, shadow DOM,
  cookies, storage, IndexedDB, variables, React and Vue components, and data the page unscrambles into JSON.
- **When it arrives.** While the page loads, after your steps, after a reload, or in a live quiz before or within 2.5 seconds
  of the question.
- **How many questions.** Three where the field has a telling name, such as `correct`. Otherwise about 6 with four options or
  10 with true or false. With fewer, a match could be luck, and it is listed as "worth a look".

## What it cannot do

- "No leak found" means it found none, not that there is none. Each report ends with what that run could not check, such as
  questions that never appeared.
- It cannot see through real encryption, a homemade formula or an unusual hash, or read binary messages.
- It sees only what arrives before the first answer. A quiz that waits for an answer before it loads the next question is
  checked on the first.
- A live quiz that shows its questions only on a shared screen, or as pictures, cannot be checked.
- A live quiz that sends the key to players who come back needs one `--reload` per question; a single one proves too little.
- A leak that needs a second player, or an unusual order of steps, is missed.
- Leave questions with more than one right answer out of the answers file.
- It cannot stop someone photographing the screen or asking a friend.

Use it on quizzes you own.
