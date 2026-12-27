// Plays an open web-stage lesson (stage.html in a sandboxed iframe + parent <audio>), matching engine/stage/player.js's API.
export function createOpenPlayer({ iframe, lesson, src, stageUrl, onState = () => {} }) {
  const dur = Math.max(0.01, Number(lesson.dur) || 0.01);
  const parts = lesson.parts || [{ t: 0, title: lesson.title || '' }];
  const says = lesson.says || [];

  const audio = new Audio(src);
  audio.preload = 'auto';
  audio.playsInline = true;

  let t = 0, playing = false, rate = 1, waiting = false, ended = false, raf = 0, lastWall = 0;
  let iframeReady = false, snapSeq = 0;
  let targetMap = new Map();
  const pendingSnaps = new Map();

  const post = (msg) => {
    try { iframe.contentWindow?.postMessage(msg, '*'); } catch {}
  };

  const setTargets = (list) => {
    const next = new Map();
    for (const item of Array.isArray(list) ? list : []) {
      if (!item?.id || !item.box) continue;
      next.set(item.id, {
        kind: item.kind || 'shape',
        text: String(item.text || ''),
        box: item.box,
        words: Array.isArray(item.words) ? item.words : (item.text ? [{ s: String(item.text), box: item.box }] : []),
      });
    }
    targetMap = next;
  };

  const onMessage = (ev) => {
    if (ev.source !== iframe.contentWindow || !ev.data || typeof ev.data !== 'object') return;
    const msg = ev.data;
    if (msg.type === 'ready') {
      iframeReady = true;
      setTargets(msg.targets);
      post({ type: 'seek', t, wantTargets: true });
    } else if (msg.type === 'targets') {
      setTargets(msg.targets);
    } else if (msg.type === 'snapshot' && pendingSnaps.has(msg.id)) {
      const done = pendingSnaps.get(msg.id);
      pendingSnaps.delete(msg.id);
      done(msg.dataUrl || null);
    }
  };
  window.addEventListener('message', onMessage);

  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.src = `${stageUrl}${stageUrl.includes('?') ? '&' : '?'}embed=1`;

  const partAt = (sec) => Math.max(0, parts.findLastIndex((p) => sec >= p.t - 0.01));
  const saidAt = (sec) => {
    for (let i = says.length - 1; i >= 0; i--) {
      const s = says[i];
      if (sec >= s.t0 - 0.02 && sec <= s.t1 + 0.12) return s.text;
    }
    return '';
  };

  const state = () => ({ t, dur, playing, rate, waiting, ended, part: partAt(t), said: saidAt(t) });
  const report = () => onState(state());

  function show(sec, wantTargets = false) {
    t = Math.max(0, Math.min(dur, Number(sec) || 0));
    ended = t >= dur - 0.05;
    if (iframeReady) post({ type: 'seek', t, wantTargets });
  }

  function tick(now) {
    if (!playing) return;
    if (!audio.paused && Number.isFinite(audio.currentTime)) show(audio.currentTime);
    else {
      const dt = (now - lastWall) / 1000;
      lastWall = now;
      show(t + dt * rate);
    }
    report();
    if (t >= dur - 0.03) { pause(); ended = true; report(); return; }
    raf = requestAnimationFrame(tick);
  }

  function play() {
    if (t >= dur - 0.05) seek(0);
    playing = true;
    ended = false;
    lastWall = performance.now();
    audio.playbackRate = rate;
    try { if (Math.abs(audio.currentTime - t) > 0.15) audio.currentTime = t; } catch {}
    audio.play().catch(() => {});
    report();
    raf = requestAnimationFrame(tick);
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(raf);
    audio.pause();
    show(t, true);
    report();
  }

  function seek(sec) {
    show(sec, true);
    try { audio.currentTime = t; } catch {}
    report();
  }

  function setRate(r) {
    rate = Math.max(0.5, Math.min(2.5, Number(r) || 1));
    audio.playbackRate = rate;
    report();
  }

  const onWaiting = () => { waiting = true; report(); };
  const onPlaying = () => { waiting = false; report(); };
  const onEnded = () => { playing = false; cancelAnimationFrame(raf); t = dur; ended = true; show(dur, true); report(); };
  audio.addEventListener('waiting', onWaiting);
  audio.addEventListener('playing', onPlaying);
  audio.addEventListener('ended', onEnded);

  /** Captures a 1920x1080 image from the sandboxed stage for tutor board snapshots (board.js:picture). */
  function snapshot() {
    if (!iframeReady) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = ++snapSeq;
      const timer = setTimeout(() => { pendingSnaps.delete(id); resolve(null); }, 1500);
      pendingSnaps.set(id, (dataUrl) => {
        clearTimeout(timer);
        if (!dataUrl) return resolve(null);
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = dataUrl;
      });
      post({ type: 'snapshot', id });
    });
  }

  function destroy() {
    playing = false;
    cancelAnimationFrame(raf);
    audio.pause();
    audio.src = '';
    audio.removeEventListener('waiting', onWaiting);
    audio.removeEventListener('playing', onPlaying);
    audio.removeEventListener('ended', onEnded);
    window.removeEventListener('message', onMessage);
    for (const done of pendingSnaps.values()) done(null);
    pendingSnaps.clear();
  }

  const stage = {
    get t() { return t; },
    show: (sec) => show(sec, true),
    targets: () => targetMap,
    snapshot,
    turn() {},
    unturn() {},
  };

  return { play, pause, toggle: () => (playing ? pause() : play()), seek, setRate, destroy, state, stage };
}
