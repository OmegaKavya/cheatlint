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

Give it a saved reply (JSON, HTML, JavaScript, XML or CSV), a HAR recording, or pipe one in. This also works for phone
apps and plain APIs.

```
curl -s http://localhost:3000/api/quiz/4 | cheatlint - --answers answers.json
```

## In your own tests

```js
import { findLeaks } from 'cheatlint';

assert.deepEqual(findLeaks(await response.json(), answers), []);
```

It throws when none of the questions are in the reply, so a test that looked at an error page does not pass.

## In GitHub Actions

Add cheatlint to your dev dependencies first, and change the start command and address to yours. A leak fails the build:
the exit status is 0 when nothing was found, 1 for a leak and 2 when it could not check.

```yaml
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
```
