# More ways to use it

## A quick look without an answers file

```
cheatlint http://localhost:3000/quiz --click "Start quiz"
```

This only finds fields with a telling name, such as `correct` or `answer`. It never says that a quiz is safe.

## Getting to the questions

| Your quiz | Add |
| --- | --- |
| has a start button | `--click "Start quiz"` |
| asks for a name or code | `--type "Your name=Sam"` before the `--click` |
| needs a sign-in | `--login state.json`, a storage state saved with Playwright |
| has a page for each question | all the addresses, one after another |

Leave out `options` in the answers file for typed answers.

## Live quizzes

If a host moves the questions on, keep watching for a while, here 60 seconds:

```
cheatlint http://localhost:3000/join --type "Your name=Sam" --click Join --watch 60 --answers answers.json
```

Showing the answer after a question closes is fair. So an answer that arrives more than 2.5 seconds after its question is
listed as "sent later" and does not count as a leak.

Some live quizzes send the answer to a player who reloads and comes back. To test that, reload once for each question:

```
... --click Join --reload --click Rejoin --reload --click Rejoin --reload --click Rejoin
```

## Without a browser

Give it a saved reply (JSON, HTML, JavaScript, XML or CSV), a HAR recording from your browser's network tab, or pipe one in. This also works for phone
apps and plain APIs.

```
curl -s http://localhost:3000/api/quiz/4 | cheatlint - --answers answers.json
```

## In your own tests

Add it to your project with `npm install -D github:OmegaKavya/cheatlint`, then:

```js
import { findLeaks } from 'cheatlint';

assert.deepEqual(findLeaks(await response.json(), answers), []);
```

It throws when none of the questions are in the reply, so a test that looked at an error page does not pass. With only one
or two questions, it still returns a field that is named like a key and points at the right answer.

## In GitHub Actions

Change the start command, address and button to yours:

```yaml
on: [pull_request]
jobs:
  cheatlint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - run: npm ci
      - run: npm start &
      - uses: OmegaKavya/cheatlint@v0.1.0
        with:
          quiz: http://localhost:3000/quiz
          answers: answers.json
          steps: |
            click Start quiz
```

It waits up to a minute for your quiz to start, and needs Chrome, which GitHub's own runners have. Each line under `steps` is one thing to do before the questions appear:
`click Start quiz`, `type Your name=Sam`, `reload` or `watch 60`.

The build fails on a leak (exit status 1), and also when the check could not be done or was not sure (2).
