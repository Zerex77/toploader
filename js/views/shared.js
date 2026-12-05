// Opening a shared deck link: show the deck as a preview the person can save.
import { decodeDeck } from '../share.js';
import { setPreview } from '../preview.js';
import { pageHeader } from '../ui.js';

export async function render(el, code) {
  try {
    const d = await decodeDeck(code);
    let h = 0; for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) | 0;
    const pid = 'preview-sh' + (h >>> 0).toString(36);
    setPreview(pid, d);
    location.replace('#/deck/' + pid);
  } catch {
    el.innerHTML = `${pageHeader('Shared deck', { back: '#/decks' })}<div class="empty"><b>This deck link doesn't work</b>It may have been cut off when it was copied. Ask for the link again.</div>`;
  }
}
