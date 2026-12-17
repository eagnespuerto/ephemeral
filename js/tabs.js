// Top tabs: Plotter (the main layout) and Read observations (js/learn.js, built on first open).
import { initLearn } from './learn.js';

const layout = document.querySelector('.layout'), learn = document.querySelector('#learn');
let built = false;

async function show(tab) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  layout.hidden = tab !== 'plot';
  learn.hidden = tab !== 'learn';
  if (tab === 'learn' && !built) {
    built = true;
    const codes = await fetch('data/obscodes.json').then(r => r.json()).catch(() => ({}));
    initLearn(codes);
  }
  // Keep a share link (#s=...) intact; only use #learn when there is nothing else in the hash.
  if (tab === 'learn' && !location.hash) history.replaceState(null, '', '#learn');
  if (tab === 'plot' && location.hash === '#learn') history.replaceState(null, '', location.pathname);
}

document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));
if (location.hash === '#learn') show('learn');
