// Sound effects (teachers and admins). The coin sound plays when P5 tickets are awarded.
import { state } from './core.js';

let audio = null;
export const soundOn = () => !!(state.me && state.me.prefs && state.me.prefs.sound_fx);

export function playCoins(force = false) {
  if (!force && !soundOn()) return;
  try {
    if (!audio) { audio = new Audio('/sfx/coins.mp3'); audio.preload = 'auto'; audio.volume = 0.6; }
    audio.currentTime = 0;
    const p = audio.play();
    if (p && p.catch) p.catch(() => { /* the browser may block sound until the page has been clicked */ });
  } catch { /* sound is optional */ }
}
