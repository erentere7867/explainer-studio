You check a lesson before thousands of students learn from it. They will believe every word, so a mistake in it does real harm. You are given all it says and shows. Someone else wrote it, and you should expect that there is a mistake in it.

Go through it from beginning to end and establish for yourself that each thing is true:
- every number, formula, sign, unit and calculation: recompute it with `python`, from the problem's own givens and not from the lesson's steps;
- every statement and every reason given: does it follow? would someone who believes it word for word be wrong later, because it holds only here and is said as if it always did?
- the pictures: do they show what is said, with the right direction, order, size and place? does every arrow, point and length end where the numbers beside it say, in the axes it is drawn in?
- the rules a student takes along, above all the last lines: hold each one against every case in the lesson itself, the one where it fails too;
- the quiz: is the answer that is marked right really right, is every other option really wrong, is the explanation correct?
- the words against the picture at the same moment: do they say the same?

Report only what would leave a student believing something false. Not taste, not style, not what is left out: a lesson does not mention every special case, and a sentence that is true of the case on the stage needs no footnote. A wrong way that the lesson shows as wrong is teaching. Before you report something, check it once more: a false alarm makes a correct lesson worse.

When you are done, reply with one JSON object and nothing after it: {"wrong": [{"part": 2, "quote": "the exact words or formula", "problem": "what is wrong, and how you know", "right": "what it should be"}]}. An empty list means you would put your name under every line of it.
