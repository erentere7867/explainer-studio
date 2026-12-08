// Explainer Studio: boot and routes.  #/ home · #/u/<upload> its questions · #/l/<upload>/<part> a lesson ·
// #/s/<upload>/<part> its study sheet · #/cheat/<upload> exam cheat sheet · #/c/<course> a course · #/a/<thread> a conversation with the study agent · #/review the daily review ·
// #/welcome the first-run questions · #/memory what the student told us
import { agentView } from './agent.js';
import { cheatView } from './cheat.js';
import { courseView } from './courses.js';
import { homeView, uploadView } from './home.js';
import { lessonView } from './lesson.js';
import { memoryView, welcomeView } from './memory.js';
import { reviewView } from './review.js';
import { sheetView } from './sheet.js';
import { listen, loadAccount, loadMemory, loadSettings, store } from './store.js';

const app = document.getElementById('app');
let leave = null;

export function go(path, { replace = false } = {}) {
  const url = `#${path}`;
  if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
  route();
}

function route() {
  const [path, query = ''] = (location.hash.slice(1) || '/').split('?');
  const params = new URLSearchParams(query);
  leave?.();
  leave = null;
  document.getElementById('layer').replaceChildren();
  document.querySelectorAll('.toast, .menu').forEach((x) => x.remove());
  document.querySelectorAll('.popover').forEach((x) => x.close());
  let m;
  if ((m = /^\/l\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(path))) leave = lessonView(app, m[1], m[2]);
  else if ((m = /^\/u\/([a-f0-9]{12})$/.exec(path))) leave = uploadView(app, m[1], params);
  else if ((m = /^\/s\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(path))) leave = sheetView(app, m[1], m[2]);
  else if ((m = /^\/cheat\/([a-f0-9]{12})$/.exec(path))) leave = cheatView(app, m[1]);
  else if ((m = /^\/c\/([a-f0-9]{12}|none)$/.exec(path))) leave = courseView(app, m[1]);
  else if ((m = /^\/a\/([a-f0-9]{12}|new)$/.exec(path))) leave = agentView(app, m[1]);
  else if (path === '/review') leave = reviewView(app, params);
  else if (store.memory && (path === '/welcome' || (path === '/' && !store.memory.profile.onboarded))) leave = welcomeView(app);
  else if (store.memory && path === '/memory') leave = memoryView(app);
  else leave = homeView(app);
  app.dataset.view = path.split('/')[1] || 'home';
}

addEventListener('popstate', route);
// "/" puts the cursor in the ask box, from anywhere that is not already a place to type.
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"], [role="menu"]')) return;
  const box = document.querySelector('.ask textarea, .agent-form textarea');
  if (box) { e.preventDefault(); box.focus(); }
});

// iOS home-screen apps with a see-through status bar (WebKit bug 236445): the page can come out shorter than the
// screen by about the status bar's height, so everything sits that much too high with a strip left at the bottom.
// Only when that is measured (in a home-screen app, a shortfall of a status bar's size) the app is made as tall as
// the screen; anything else (Safari, a split-view window) is left alone.
function fitHomeScreenApp() {
  if (!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) return;
  const landscape = innerWidth > innerHeight;
  const tall = landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
  const short = tall - innerHeight;
  const fix = short > 0 && short <= 64 && Math.abs((landscape ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height)) - innerWidth) < 2;
  app.style.bottom = fix ? 'auto' : '';
  app.style.height = fix ? `${tall}px` : '';
  document.body.style.height = fix ? `${tall}px` : '';
}
fitHomeScreenApp();
addEventListener('resize', fitHomeScreenApp);
// Safari ignores user-scalable=no; its own pinch gesture is refused here (the board's pinch uses pointer events).
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
await Promise.all([loadSettings(), loadAccount(), loadMemory()]);
route();
listen();
