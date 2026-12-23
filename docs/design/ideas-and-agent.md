# Design: one list of ideas, one agent, one lesson pipeline

Status: approved by the owner and built on 2026-12-22; lessons (section 5) on 2026-12-24. `docs/agents/map.md` says how it works now;
this says why.

## The problem in one paragraph

The app has no shared notion of *what is being taught*. The lesson cache, question bank, mastery, plan and mistake list
each name ideas their own way, so they can't work together. The assistant and the tutor don't know about each other, and
the lesson writer never hears what the student told either of them. Lessons on a topic and lessons on a question are two
pipelines, and the first got less checking.

Measured on the live instance:

| What | Result |
|---|---|
| 12 plan topics looked up by today's text matching | 1 tracked idea, 1 lesson, 0 stored questions found |
| 32 topic names sorted into 28 ideas by text matching / by one model call | 8 / 29 right; the call cost $0.000155 for all 32, 0.8 s |
| Student's saved note: "I don't know … line integrals yet" | the plan's own button built *Line integrals* with `knows: (none)`, five days later |
| Lessons watched to 93–99 % that count as watched | 0 |

## 1. Ideas

```
ideas        id, name, subject, status (active | proposed | merged_into)
idea_names   name_norm → idea_id          every name ever seen, in any language
idea_needs   idea_id → needs_idea_id      prerequisites
```

Lessons, question templates, mastery rows, plan steps and mistakes store `idea_id`. No table keeps a free-text concept.

**Resolving a name** (`app/ideas.mjs`, one function: `resolve(names[]) → idea ids`):

1. Look the name up in `idea_names`. Free. This is the normal case.
2. Not there: SQLite full-text search picks the ~10 nearest ideas (free), and one small call says which one, or none.
   All of a lesson's or upload's names go in one call. The answer is saved as a new name.
3. None fits: a new idea is created as `proposed`, with its prerequisites, and is usable at once.

A name is paid for once, for all students, so the cost follows the number of *different wordings*, not students.

**Wrong merges are the risk** (the test filed "magnetic flux" under "electric flux"). So: a merge is recorded and can be
undone; a nightly off-peak pass re-reads new names and `proposed` ideas with reasoning on; and names with little evidence
never overwrite a confirmed one. No embeddings or vector database: a few thousand ideas don't need one.

## 2. Who the AI is

Today: 14 system prompts, and three conversations that can't see each other. Proposed:

| Role | What it does | Sees | Output |
|---|---|---|---|
| **The agent** (one) | Talks to the student everywhere: home, course, on a board | the student's memory, where they are, the board if there is one | words, board marks, actions |
| **The lesson maker** (worker) | Makes lessons | the topic, its place in the subject; **never the student** | lessons |

The assistant and today's tutor become the agent. The lesson maker stays separate because its work is shared between students:
anything personal in its prompt would either leak to others or make the lesson unshareable.

- One conversation per student. Opening a lesson adds a *place* (lesson record, current board, ink) to it; leaving removes
  it. "You got the 4π wrong on that board yesterday" becomes possible.
- "Slower" or "another way" is explained by the agent in its own words, there and then. Only when a student asks for a lesson told
  differently is one made for them, from a copy of everyone's.
- Two fixed tool sets, one off the board and one on it, so each prompt prefix stays cached. On a board the agent answers
  directly; a tool runs only when something has to change. Target: first words within 0.7 s, as the tutor does now.
- It never decides what to study next. It calls `next()` (section 4) like every screen does.

## 3. Memory

The parts that exist and stay: bounded notes with add/rewrite/remove, a frozen snapshot per window for caching, a reset
after 3 idle hours with a summary, and search over old messages.

| Layer | Written by | In the prompt |
|---|---|---|
| **Card** (≤1,200 characters): goals, what they lack, how they learn, constraints | the agent | always |
| **Diary**: one line per thing that happened ("watched Gauss to 94 %; mock exam 1/6; forgot the 4π") | code, from the event log, $0 | last 2 days |
| **Everything**: messages, lessons, mistakes | code | on search only |

**Wrap-up.** When the conversation goes idle, a lesson ends or the window passes its token budget, one small call returns
both the summary *and* edits to the card. Today only the summary is written, so a fact the model didn't think to save
mid-chat is lost when the window moves on. (The assistant's summary calls so far cost $0.0001–0.0003.)

## 4. What to do next

One function, `next(student, now)`, computed on every read, never stored: ideas the exam needs × how much is still missing ×
how soon, prerequisites first, reviews capped to land before the exam. Home, course, calendar, review and the agent show
its answer. It replaces `studyPlan`, `recommendedNext`, `stepsFor`, `pickTargets`, `personalFocus` and the stored plan rows
(the student's own pinned steps stay).

Mastery splits "never knew it" from "forgot it": only recall fades with time, not the evidence that something was wrong.
The event log is complete, so the old history is replayed into the new model.

## 5. One lesson per topic

A lesson written in one go, live, by a model filling in a form of boards came out like a form: correct, and forgettable. A good
teacher knows the topic, tries several ways to explain it, looks at what they made, throws half away and does it again. So:

- **Made once, for everyone.** One lesson per topic and subject, with no levels or styles, as long as the topic needs. The money and the
  time that went into many quick versions go into one good one. The next three of every plan are made ahead, so nobody waits.
- **One agent, one session, few rules.** It has a blank stage, real code and its own eyes (pictures of what it made), and is told what a great
  lesson does to a student rather than what to put where. Forms made every lesson look alike; errors that say what is wrong do not.
- **Someone else looks.** Who wrote something reads past their own mistakes. A separate reader picks the best of three sketches; a checker
  recomputes everything; a student who knows only what comes before says where they were lost.
- **The goal is that it clicks.** The lesson never stops the student and never asks what they cannot know. Its questions come after it, and each
  leads back to the part that explains it.
- **It knows its place.** A page per subject (notation, colours, recurring cases), summaries of the lessons before and after, and the one to three
  things it builds on, which the student can open first. A course that needs less of a topic (vector calculus for electromagnetics) gets its own
  lesson, made out of the full one.

## Order

| Step | What | Proves itself by |
|---|---|---|
| 0 | Writer sees its numbers (done, this branch) | wrong comparisons, rewrites, cost |
| 1 | Ideas: tables, resolver, migration of the live data | the 32-name test; plan topics that find their lesson |
| 2 | `next()` and the mastery fix; delete the five deciders | the owner's own history replayed: is tonight's advice right? |
| 3 | One agent, wrap-up memory, diary | recorded assistant (20) and tutor (6) cases, first-word time, cost per turn |
| 4 | One lesson per topic, made by an agent | the owner's own exams; quiz results after each lesson |
| 5 | Lessons made ahead of every plan | lessons opened that were there already |

Each step ships alone, deletes what it replaces in the same change, and has a before/after run under $0.05.

