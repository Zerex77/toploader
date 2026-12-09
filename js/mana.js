// Mana cost as little colored symbols.
import { esc } from './ui.js';

export function manaHtml(mc, cmc, land) {
  if (land) return '';
  if (!mc) return cmc != null ? `<i class="ms ms-n">${cmc}</i>` : '';
  const syms = mc.split(' // ')[0].match(/\{[^}]+\}/g) || [];
  return syms.map(t => {
    const v = t.slice(1, -1).toUpperCase();
    if (/^[WUBRGC]$/.test(v)) return `<i class="ms ms-${v.toLowerCase()}">${v === 'C' ? '◇' : ''}</i>`;
    if (/^[WUBRG]\/[WUBRGP]$/.test(v)) { const [a, b] = v.split('/'); return `<i class="ms ms-h" style="--a:var(--m-${a.toLowerCase()});--b:var(--m-${b === 'P' ? a.toLowerCase() : b.toLowerCase()})">${b === 'P' ? 'φ' : ''}</i>`; }
    return `<i class="ms ms-n">${esc(v)}</i>`;
  }).join('');
}
