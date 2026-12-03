# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
University STEM students (chemistry, physics, maths, statistics, engineering, economics) studying alone from exams and problem sets, often before an exam. Primary device is an iPad with Apple Pencil, installed as a full-screen app from Safari's Home Screen; the product must also work well on phones and desktops ("usable on every device").

## Product Purpose
Turns a student's uploaded question (photo, scan, PDF or text) into a narrated, subtitled lesson that builds itself on a board in step with the voice, then lets the student ask a tutor, write on the board, change the lesson and quiz themselves. Success: the student understands the question from zero and can solve the next one. Intended to become a subscription product once the harness, cost and design are optimized.

## Positioning
A neighboring product (ChatGPT, Photomath, Khan Academy) could not truthfully copy the combination of:
- **Verified numbers:** a solver runs code; every number on the board or in the narration traces to a computed fact, the question, or a derived expression, or the lesson is not made.
- **A lesson that builds itself on a board:** KaTeX maths and chemistry, self-drawing SVG, rotating 3D models, timed word by word to the narration, with pauses for the student to predict and try.
- **A tutor that sees and draws:** it knows exactly what is on screen, answers about what the student circled or wrote, and marks the board as it explains.
- **Teaching from zero:** puzzle first, concepts just in time, one colour per quantity, built equations, recognition and transfer; the narration never reads the answer options.

## Operating Context
Study sessions with a question open beside paper work; lessons play large in the centre, boards as chapters underneath, tutor on the right (bottom sheet in portrait). Lessons stream and start playing while still being written. Explanation types: teach (5–10 min), explain (3–5 min), quick (1.5–3 min). A printable study sheet carries boards, ink and tutor explanations.

## Capabilities and Constraints
- Client is plain ES modules with no framework (`app/public/`, tokens in `css/app.css`); engine and server are Node.
- Pen input via Pointer Events with pressure; finger or mouse writes only when writing is on, otherwise a tap plays or pauses.
- Cost-conscious by design: cheap models by default (DeepSeek Flash), per-stage cache, a cost meter; latency matters (lessons play while written).
- Not decided: subscription pricing, plans, accounts beyond the current password sign-in.

## Evidence on Hand
Reference lessons in `lessons/` (notably `lessons/kim101e-plan/q01.json`, rated "wow, that was great" by the owner). There are no real testimonials, customers, ratings or benchmarks beyond internal measurements in README.md; future work must not invent any.

## Product Principles
1. The lesson is the product: teaching method over feature breadth.
2. Never show an unverified number; trust is the moat.
3. The board is the stage; interface chrome recedes while a lesson plays.
4. Every device is first-class, iPad with Pencil first.
5. Cost and latency are product qualities, visible in design choices.

## Accessibility & Inclusion
Subtitles always available; narration has speed control; touch targets suit finger and Pencil. Specific standard (e.g. WCAG AA) not yet confirmed.
