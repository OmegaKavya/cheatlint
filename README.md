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

You need Node 20 or later and Google Chrome.

    node src/cli.js http://localhost:3000/quiz --answers answers.json --click "Start quiz"

`answers.json` is your own key:

    [
      { "question": "What is 7 x 8?", "options": ["54", "56", "63", "64"], "answer": "56" }
    ]

Leave out `options` for typed answers. For a quiz behind a sign-in, pass a Playwright storage state with `--login`. To
join a live quiz, fill in the form first: `--type "Your name=Sam" --click Join`. If each question has its own page, give
all the addresses.

The page is reloaded once at the end, because some quizzes bring back more than they first sent. To reload in the
middle of a live quiz, put `--reload` among the steps, once per question:

    ... --click Join --reload --click "Rejoin" --reload --click "Rejoin" --reload --click "Rejoin"

If your quiz shows the right answer when time runs out, that is not a leak: stop before it happens.

    LEAK: the right answers were sent before anything was submitted.

      GET /api/quiz-data/os
        quiz.questions[*].answer
        the right answer (8 of 8 questions)
      cookies
        session.(decoded).current_quiz.questions.answer
        the right answer (8 of 8 questions)

The exit status is 0 when nothing was found, 1 for a leak and 2 when it could not check, so it can fail a build.

### Without a browser

Give it a saved reply (JSON, HTML or JavaScript) or pipe one in. This also covers phone apps and plain APIs.

    curl -s http://localhost:3000/api/quiz/4 | cheatlint - --answers answers.json

It also reads HAR recordings, which browsers and phone proxies can export. Record the quiz without answering anything.

### In your own tests

    import { findLeaks } from 'cheatlint';

    assert.deepEqual(findLeaks(await response.json(), answers), []);

It throws when none of the questions are in the reply, so a test that looked at an error page does not pass.

## How it decides

The right answer is always on the page, as one of the options, so searching for its text proves nothing. cheatlint opens
the quiz, answers nothing, and reads everything that arrived: responses, scripts, HTML, cookies, storage and WebSocket
messages. Each value near a question is then read as a pointer to one of its options: a position, a letter, an id, a
flag, a hash, base64, a sentence that names it. A field is reported when it picks the right option for question after
question, more often than luck allows.

You must already have the key to run it, so it is no help to someone trying to cheat.

## How well it works

On 11 open-source quiz apps that have their own server, each run on my own computer, it found 2 that send the right
answers to the player. One of the two showed up only after I taught it to read Socket.IO messages. It called the other 9
clean, though in four of them it saw only some of the questions. One of the 9 was not clean: it sends the current answer
to a player who reloads the page in the middle of a question. I found that by reading its code, and then taught cheatlint
to reload; it now reports it, 5 questions out of 5.

Before that I tried it on made-up apps:

These 34 small quiz apps were written without sight of the detector. Each group was run once before looking at
which ones leaked.

| Group | Leaks caught | Safe quizzes wrongly accused |
| --- | --- | --- |
| First 14 apps | 4 of 8 | 0 of 6 |
| Next 20 apps, after fixing what the first group showed | 6 of 10 | 0 of 10 (one came back as "could not check") |

After more fixes it catches 16 of those 18, but it has now seen them, so that is not a fair score.

## What it cannot do

- It sees only what arrives before the first answer. A quiz that loads one question at a time is checked on the first.
- A leak that needs a second player, or an unusual order of steps, is missed.
- A key hidden behind a homemade formula or an unusual hash is missed.
- "No leak found" means it found none, not that there is none.
- It cannot stop someone photographing the screen or asking a friend.

Use it on quizzes you own.
