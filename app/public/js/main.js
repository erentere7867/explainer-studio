// Explainer Studio: boot and routes.  #/ home · #/u/<upload> its questions · #/l/<upload>/<part> a lesson
import { homeView, uploadView } from './home.js';
import { lessonView } from './lesson.js';
import { loadSettings, refresh } from './store.js';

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
  let m;
  if ((m = /^\/l\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(path))) leave = lessonView(app, m[1], m[2]);
  else if ((m = /^\/u\/([a-f0-9]{12})$/.exec(path))) leave = uploadView(app, m[1], params);
  else leave = homeView(app);
  app.dataset.view = path.split('/')[1] || 'home';
}

addEventListener('popstate', route);
await loadSettings();
route();
refresh();
