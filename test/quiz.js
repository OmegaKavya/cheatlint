// One quiz, written once, for every test. The right option is never at a fixed place.
export const QUIZ = [
  ['What is 15% of 200?', ['20', '30', '35', '45'], 1],
  ['Which planet is the largest?', ['Jupiter', 'Mars', 'Saturn', 'Earth'], 0],
  ['Who wrote "Hamlet"?', ['Dickens', 'Tagore', 'Austen', 'Shakespeare'], 3],
  ['What is the capital of Australia?', ['Sydney', 'Perth', 'Canberra', 'Hobart'], 2],
  ['How many sides does a hexagon have?', ['5', '6', '7', '8'], 1],
  ['Which gas do plants take in?', ['Oxygen', 'Nitrogen', 'Carbon dioxide', 'Helium'], 2],
].map(([question, options, right]) => ({ question, options, right, answer: options[right] }));
export const ANSWERS = QUIZ.map(({ question, options, answer }) => ({ question, options, answer }));
export const SAFE = QUIZ.map(({ question, options }, i) => ({ id: 101 + i, question, options, points: [5, 10, 5, 10, 10, 5][i], difficulty: [1, 2, 1, 3, 2, 1][i] }));
