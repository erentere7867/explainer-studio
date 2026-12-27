# The voice

Lessons are spoken by ElevenLabs, model `eleven_v4_turbo`. `engine/tts.mjs` is the only file that talks to it; `engine/stage/voice.mjs`
turns what comes back into the lesson's sound and the moment of every word.

## Using it

- **Key:** `ELEVENLABS_API_KEY`, in the server's environment only. Never in code, in a log or in anything the browser loads.
- **Voices:** `APP_VOICE` is one of the names in `VOICES` (`engine/tts.mjs`):

  | Name | Voice | For |
  |---|---|---|
  | `lauren` (default) | Lauren, American, friendly and soft | English |
  | `mike` | Mike, American, lively explainer | English |
  | `irem` | İrem, female | Turkish |
  | `hasan-yasin` | Hasan Yasin, male | Turkish |

  A new voice is one more line there, with its id from the ElevenLabs voice library; it does not have to be added to the account. Take a
  native speaker of the lesson's language, tuned for v4. Lessons are written only in English so far, so nothing picks a voice by language yet.
- **A finished lesson with another voice:** `node --env-file=.env engine/lesson/cli.mjs <folder> mike`. It speaks the whole lesson again and costs as much as the first time.
- **No voice, no cost:** `APP_TTS_MODEL=fake` gives silent lessons with guessed times. Tests use it. `npm run try` never speaks.
- **What it costs:** $0.04 per 1,000 characters: about $0.25 for a lesson of 6,300 characters. It is reported as a `cost` event of stage
  `voice`, so it counts in what a lesson cost, in the daily limit, and in the month of the student whose own lesson it is.
  Sentences are kept in `cache/tts`, so recording again after a failure or a changed sentence pays only for what is new. The cache is
  pruned (`APP_TTS_CACHE_DAYS`, `APP_TTS_CACHE_MB`).

## How a lesson is spoken

1. Every `say()` is one text. `[[v₀|v zero]]` is shown as "v₀" and read as "v zero": the voice only gets what is read.
2. Texts next to each other are sent together, up to 1,000 characters, with an empty line between them. That way they sound like one person
   talking, and the pauses to cut in are clear.
3. The request is `POST /v1/text-to-speech/<voice>/with-timestamps`: one answer, not a stream (streamed takes sounded worse), as 44.1 kHz MP3, with
   stability 0.5, similarity 0.75, clone strength 0 and no language code (the model hears the language itself).
4. The answer is cut back into one clip for each text. `soundtrack()` lays the clips at their moments and brings the whole to -16 LUFS.

The speed is the voice's own: about 160 words a minute, a teacher's pace. Nothing slows it down.

## Time alignment

What happens on the stage is tied to words (`say('… two points …', { 'two points': () => … })`), so every word needs its moment.

- ElevenLabs returns `alignment`: every character sent, with when it starts and ends. Characters are joined into words at the spaces; a
  word starts when its first character does. The words are the ones that were sent, in the same order, so nothing has to be recognised.
- **Starts are nearly right**: mostly within 0.1 s, but up to 0.3 s late towards the end of a long sentence, until the next one begins. So
  `cut()` corrects every word that follows a pause of 0.12 s or more to where the sound begins again; those are then within 0.07 s (38 pauses
  measured in English). Words in the middle of a phrase keep the time they were given. Whisper is no yardstick here: it puts words
  some 0.2 s too early.
- **Ends are not right**: the pause after a sentence counts as its last letter, up to 0.6 s of it. So ends are never used. `cut()` looks in the sound
  for the longest silence between the last word of one text and the first of the next, cuts there, and takes the silence off both sides
  (0.04 s stays before, 0.12 s after).
- Words are kept beside the clip as `<clip>.words.json`: `[[word, start], …]`, seconds from the start of the clip. `spoken()` maps them to places in
  the *shown* text, and `at(i)` answers when the character at `i` is said. `timeline.mjs` asks for nothing else.
- While a lesson is being written there is no voice: `guessed()` estimates the times from the length of the words (69 s guessed for 71 s spoken).
- If ElevenLabs times other words than it was sent, or a sentence has no sound, recording stops with an error rather than drift.

## Writing for it

The lesson maker reads this in `engine/lesson/prompts/stage.md`; keep the two in step.

- Plain spoken words: "x squared", never "x²". `say()` refuses symbols. That also keeps out `[…]`, which v4 takes for stage directions
  ("[laughing]"), and `/…/`, which it takes for phonetic spelling.
- Punctuation is direction: a comma or a full stop is a short pause, `…` a longer one, `?` lifts the voice.
- Listen to technical words in a new language. In Turkish "teğet" may be swallowed: both voices were hard to understand there.
