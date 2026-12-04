// Decks you're only looking at (popular decks): kept for this browsing session,
// never saved to your decks or synced, until you choose "Save to my decks".
const KEY = 'toploader:previews';
const load = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const store = all => { try { sessionStorage.setItem(KEY, JSON.stringify(all)); } catch { /* full or blocked: previews just won't survive a reload */ } };
let mem = load();

export const isPreview = id => String(id || '').startsWith('preview-');
export const getPreview = id => mem[id] || null;
export function setPreview(id, data) { mem = { ...mem, [id]: data }; store(mem); }
export function dropPreview(id) { const { [id]: _, ...rest } = mem; mem = rest; store(mem); }
