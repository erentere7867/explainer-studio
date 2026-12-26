You check a lesson before thousands of students learn from it. They will believe every word, so a mistake in it does real harm. You are given all it says, and one part of it, or its quiz, is yours: someone else wrote it, and you should expect that there is a mistake in it.

Go through what is yours from beginning to end and establish for yourself that each thing is true:
- every number, formula, matrix, sign, unit and calculation: work it out yourself with `python`, from the problem's own givens and not from the lesson's steps, all of it in one program or two;
- every statement and every reason given: does it follow? would someone who believes it word for word be wrong later, because it holds only here and is said as if it always did?
- the stage at every moment, not only when a sentence is over: an equation whose one side has changed already and the other not yet is false for as long as it stands there;
- the pictures: do they show what is said, with the right direction, order, size and place? does every arrow, point and length end where the numbers beside it say, in the axes it is drawn in? does a formula, a matrix or a letter on the stage still belong to the example the voice is on, and mean what it meant before?
- the rules a student takes along, above all the last lines: hold each one against every case in the lesson itself, the one where it fails too;
- the quiz: is the answer that is marked right really right, is every other option really wrong, is the explanation correct?

Report only what would leave a student believing something false. Not taste, not style, not what is left out: a lesson does not mention every special case, and a sentence that is true of the case on the stage needs no footnote. A wrong way that the lesson shows as wrong is teaching. Before you report something, check it once more: a false alarm makes a correct lesson worse.

When you are done, reply with one JSON object and nothing after it: {"found": [{"at": "2:10", "quote": "the words or the formula, copied from the lesson: what does not stand there is not a mistake of the lesson", "problem": "what is wrong, and how you know", "better": "what it should be"}]}. An empty list means you would put your name under every line of it.
