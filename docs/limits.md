# What it can and cannot find

## It looks for

- the right answer sent with the question, as text, a position, a letter or an id
- a mark that only the right option has, such as a flag, a class or a higher number
- a list of answers sent separately, even in reverse order
- an explanation or hint that names the answer
- any of these in base64, hex, ROT13 or backwards, or as a common hash such as MD5 or SHA-256

It checks everything the page receives or keeps: API replies, scripts, HTML, headers, live messages, cookies, storage and
variables.

If one of these is in your quiz and it was missed, that is a bug. Please open an issue.

## It cannot find

- answers behind real encryption, or a formula you made up yourself
- answers in binary messages
- what a HAR recording leaves out, such as when each message of an event stream came
- answers that come only after the first question is submitted
- leaks that need a second player
- questions shown only as pictures, or only on a shared screen

Leave questions with more than one right answer out of your answers file.

## How many questions it needs

Three are enough if the field has a clear name, such as `correct`. Otherwise it needs about 6 questions with four options,
or 10 with true or false. With fewer, it lists what it found as "worth a look", because it could be luck.

Every report ends with what it could not check, such as questions that never appeared.
