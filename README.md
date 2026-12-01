# Explainer Studio

Narrated, subtitled teaching videos from study material: each question becomes a sequence of full-screen boards
(KaTeX maths and chemistry, SVG drawings that build themselves, rotating 3D models) timed word by word to a
text-to-speech narration, with pauses for the viewer to think, burned-in subtitles and an `.srt` file.

The teaching method (puzzle first, concepts just in time, one colour per quantity, built equations, prediction and
"your turn" pauses, recognition and transfer) and the full authoring guide are in
[.claude/skills/explain/SKILL.md](.claude/skills/explain/SKILL.md): attach this repository to a Claude Code session
and ask for a question, a problem set or an exam to be explained.

## Setup

```bash
npm install                     # KaTeX, three.js, fonts
pip install faster-whisper      # word timing for the narration
# also needed: ffmpeg, and Playwright with Chromium (npm i -g playwright && npx playwright install chromium)
export GEMINI_API_KEY=...       # narration (gemini-3.8-flash-lite-tts)
```

## Use

```bash
node engine/cli.mjs check   lessons/<lesson> --only q01   # narration + boards, screenshots in out/<lesson>/q01/check/
node engine/cli.mjs render  lessons/<lesson> --only q01   # out/<lesson>/q01/video.mp4
node engine/cli.mjs render  lessons/<lesson>              # every part, then out/<lesson>/<lesson>.mp4 with chapters
node engine/cli.mjs preview lessons/<lesson>              # watch built pages in a browser with sound
node engine/cli.mjs join    lessons/<lesson>              # join rendered parts into one MP4 with chapters and subtitles
node engine/cli.mjs voices                                 # the 30 prebuilt voices
node engine/cli.mjs voices --sample "Hi!" --only Kore,Puck   # record samples to compare, in out/voices/
node engine/cli.mjs render lessons/<lesson> --voice Kore --style "calm, friendly"   # another voice or tone
node engine/cli.mjs validate lessons/<lesson>             # check JSON lesson plans (qNN.json), no API calls
npm test                                                  # lesson-plan harness self-test
```

A part is either a hand-written `qNN.mjs` or a **JSON lesson plan** `qNN.json`: the format a low-cost model fills
in, validated by the harness and compiled to the same scenes. See [docs/lesson-plan.md](docs/lesson-plan.md).

## Web app (prototype)

An iPad-first study app (works on a phone and a desktop too). Sign in with a password; the home screen keeps your
uploads and lessons and lets you continue where you left off. Add a photo, scan, PDF or text of a question, pick a
question and an explanation (teach, explain, quick), and the lesson plays large in the centre, with its boards as
chapters underneath and the tutor panel on the right (a bottom sheet in portrait). Voice, tone, speed, silences,
subtitles and the light/dark theme are in Settings. On an iPad, Safari → Share → Add to Home Screen installs it as a
full-screen app (manifest, icons and safe areas are set). Client: `app/public/` (plain ES modules, no framework):
`js/main.js` routes, `js/home.js` library and questions, `js/lesson.js` the lesson view, `js/sheets.js` sheets and the
library drawer, `css/app.css` the design tokens and layout. The model (`APP_LLM`, default
`gemini:gemini-4-hydrogen`) reads the upload, solves the question with code and writes the lesson; every check of the
pipeline applies.

```bash
APP_PASSWORD='...' GEMINI_API_KEY='...' node app/server.mjs        # here, on the first free port from 8787
APP_PASSWORD='...' GEMINI_API_KEY='...' bash deploy/vps.sh         # on a Debian/Ubuntu server: installs everything, starts it
```

## How it works

| File | Role |
|---|---|
| `engine/dsl.mjs` | Authoring vocabulary: scenes, beats, blocks (text, maths, tables, options, SVG, 3D) and ops (highlight, show, strike, pick, pause). |
| `engine/tts.mjs` | Gemini TTS, one request per question, cached on disk; tone set with `speech_metadata.style`. |
| `engine/align.py` | Whisper word timestamps, so every block appears when its sentence is actually spoken. |
| `engine/build.mjs` | Lays out the timeline: cuts the narration between beats, inserts board changes and pauses, writes the page, audio and subtitles. |
| `engine/runtime.js` | Runs in the page: `seek(t)` sets the board exactly as it is at time t, so frames are reproducible. |
| `engine/render.mjs` | Headless Chromium captures only frames that change; ffmpeg holds still frames and adds the audio. |
| `engine/plan/` | JSON lesson plans: schema and teaching styles, component library (parameterised drawings), validator with fix messages, compiler to scenes. |
| `lessons/` | One folder per lesson; `lesson.mjs` sets the title and voice, `qNN.mjs` or `qNN.json` are the parts. |
