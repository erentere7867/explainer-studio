# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
STEM students (high school and university: chemistry, physics, maths, statistics, engineering, economics) studying independently across full courses and exam periods. Primary device is an iPad with Apple Pencil installed as a full-screen web app from Safari's Home Screen, while working cleanly on phones and desktops.

## Product Purpose
An all-in-one STEM study app. Every topic of a course has one narrated, animated lesson, made to be better than the best video on it; a question (typed, photo, scan or PDF) gets one of its own. Everything a student does is remembered as what they know: it decides today's plan before each exam, what to practise, and what the tutor says.

## Positioning
What a chat with a model cannot do:
- **Numbers that are worked out, not written.** Every number in a lesson, a tutor's reply or a practice question comes from a program that ran, and practice answers are worked out twice, independently.
- **A lesson, not a wall of text.** Maths, drawings and 3D models appear, move and change with the words that speak of them. It is a film the student can touch: write on it, turn what is in space, circle something and ask. It never stops them; questions that show whether it clicked come after it, each with the way back to the part that explains it.
- **Practice like the real exam.** A photo or PDF of a past exam, or of what the teacher writes on the board, and practice and mock exams ask the way that teacher does, with new problems worked out by code.
- **One tutor that knows the student.** The same tutor in the chat and beside every lesson. It teaches in writing, and makes a narrated lesson when asked for one. It sees the board, the student's ink and photos of their work, draws on the board, remembers what matters, and does things (starts lessons and practice, keeps courses, exams and reminders).
- **A plan that follows from the evidence.** Courses are lists of ideas; what is shaky or fading, and the days left to the exam, decide what comes next.

## Operating Context
Home with today's plan (`#/`), courses (`#/courses`, `#/c/<id>`), practice, review and mock exams (`#/practice`), calendar (`#/calendar`), the tutor (`#/a`), what the app remembers (`#/memory`), cheat sheets (`#/cheat/<id>`), printable study sheets (`#/s/<id>`) and the distraction-free lesson player (`#/l/<id>`).

## Capabilities and Constraints
- Client is plain ES modules with no framework (`app/public/js/`, design tokens in `app/public/css/app.css`); engine and server are Node.js with one SQLite database.
- Pen input via Pointer Events with pressure (`perfect-freehand`, stroke and precise eraser); finger or mouse writes only when writing mode is on, otherwise taps play or pause and two fingers pinch-zoom.
- Cheap to run by design: DeepSeek Flash for every stage, one lesson per topic for all students, practice questions shared between them, new versions of a question without a model call, and one agent whose start is always read from the provider's cache.
- Students sign in with an emailed code, Google or Apple; Free gives 5 new lessons a month, and Plus, by the month or the year, gives 30.

## Evidence on Hand
Offline test suites (`npm test`) and measured runs with the real model (`bench/`). No external customer testimonials or ratings exist; future work must not invent any.

## Product Principles
1. Teaching quality and conceptual mastery over feature bloat.
2. Never show an unverified number; verified computation is the moat.
3. The lesson is the stage; interface chrome recedes while it plays.
4. Every device is first-class, iPad with Apple Pencil first.
5. Cost and latency are product qualities, visible in architecture and caching.

## Accessibility & Inclusion
Subtitles always available; playback speed control; touch targets sized for finger and Pencil (`--touch: 44px`); reduced-motion and light/dark/print themes supported.
