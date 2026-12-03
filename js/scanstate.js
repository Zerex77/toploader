// Hand-off from the scanner to the card page: the match it picked plus the runner-up cards.
export const scanState = { key: null, alternatives: [], read: '', at: 0 };

export function setScanResult(key, alternatives, read) {
  Object.assign(scanState, { key, alternatives, read, at: Date.now() });
}

// The card page calls this once; returns the hand-off only if it is fresh and for this card.
export function takeScanResult(key) {
  if (scanState.key !== key || Date.now() - scanState.at > 15000) return null;
  const r = { ...scanState };
  scanState.key = null;
  return r;
}
