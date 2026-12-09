# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
STEM students (high school and university: chemistry, physics, maths, statistics, engineering, economics) studying independently across full courses and exam periods. Primary device is an iPad with Apple Pencil installed as a full-screen web app from Safari's Home Screen, while working cleanly on phones and desktops.

## Product Purpose
An all-in-one STEM studying platform centered on verified, narrated board lessons. Students organize their courses and exam schedules, ask a persistent study assistant to teach any topic from zero or solve uploaded questions (photo, scan, PDF, or text), annotate boards with Apple Pencil, check handwritten paper or board work with a board-aware tutor, generate exam cheat sheets, and retain mastery through spaced-repetition daily review and mistake-targeted drills.

## Positioning
A neighboring product (ChatGPT, Photomath, Khan Academy) could not truthfully copy the combination of:
- **Verified numbers everywhere:** a sandboxed Python solver checks every numeric value in lessons, tutor calculations (`<calc>`), and parameterized practice quizzes, or refuses to publish it.
- **A lesson that builds itself live on a board:** KaTeX maths and chemistry, self-drawing parameterised SVG components, and rotating 3D models timed word by word to narration, streaming board by board with prediction pauses.
- **A tutor that sees, draws, and grades:** aware of the live board, student ink, and uploaded photos of paper working; draws animated marks directly on the board and offers on-demand slower or alternative boards without altering the original lesson.
- **Connected course memory and mastery:** persistent student profile, multi-exam course tracking, study assistant with workspace tools, spaced-repetition review, Mistake Radar, and `$0.00` parameterized question-bank drills.

## Operating Context
Full study workflow across courses (`#/courses`, `#/c/<id>`), study assistant (`#/a`), daily review (`#/review`), student memory (`#/memory`), exam cheat sheets (`#/cheat/<id>`), printable study sheets (`#/s/<id>/<part>`), and the distraction-free lesson player (`#/l/<id>/<part>`). Explanation modes: `teach` (5–10 min), `explain` (3–5 min), `quick` (1.5–3 min), and `topic` lessons taught from zero.

## Capabilities and Constraints
- Client is plain ES modules with no framework (`app/public/js/`, design tokens in `app/public/css/app.css`); engine and server are Node.js with a unified SQLite WAL database (`app/db.mjs`).
- Pen input via Pointer Events with pressure (`perfect-freehand`, stroke & precise eraser); finger or mouse writes only when writing mode is toggled, otherwise taps play/pause and two fingers pinch-zoom.
- Cost- and latency-conscious by design: DeepSeek Flash by default, adaptive Python-verified solving, per-stage & fuzzy lesson caching, shared solution cache, `$0.00` parameterized question bank, and live board streaming.
- Supports owner passcode and multi-user student email/password accounts with tiered monthly/daily usage plans.

## Evidence on Hand
Reference lesson in `lessons/kim101e-plan/q01.json` and offline selftest suites (`engine/plan/selftest.mjs`, `engine/ai/selftest.mjs`, `app/selftest.mjs`). No external customer testimonials or ratings exist; future work must not invent any.

## Product Principles
1. Teaching quality and conceptual mastery over feature bloat.
2. Never show an unverified number; verified computation is the moat.
3. The board is the stage; interface chrome recedes while a lesson plays.
4. Every device is first-class, iPad with Apple Pencil first.
5. Cost and latency are product qualities, visible in architecture and caching.

## Accessibility & Inclusion
Subtitles always available; playback speed control; touch targets sized for finger and Pencil (`--touch: 44px`); reduced-motion and light/dark/print themes supported.
