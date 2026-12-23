import test from 'node:test';
import assert from 'node:assert/strict';
import { RESOLUTION_STYLES, resolutionStyle, resolutionLabel, prefixResolutionLabel } from '../lib/resolution-style.mjs';

test('every supported resolution has a stable marker, accessible text and shared preview color', () => {
  const expected = [
    ['2160', '🟣', '4K', '#b989ff'], ['1440', '🟠', '1440p', '#fb923c'],
    ['1080', '🔵', '1080p', '#60a5fa'], ['720', '🟢', '720p', '#4ade80'],
    ['480', '🟡', '480p', '#facc15'], ['unknown', '⚪', 'Résolution inconnue', '#94a3b8'],
  ];
  for (const [resolution, marker, label, color] of expected) {
    assert.deepEqual(resolutionStyle(resolution), { resolution, marker, label, color });
    assert.equal(resolutionLabel(resolution), `${marker} ${label}`);
    assert.equal(resolutionLabel(resolution, { colored: false }), label);
    assert.equal(prefixResolutionLabel('Alkoscan', resolution), `${marker} ${label} · Alkoscan`);
  }
  assert.equal(Object.isFrozen(RESOLUTION_STYLES), true);
  assert.ok(Object.values(RESOLUTION_STYLES).every(Object.isFrozen));
});

test('unknown or unexpected resolution values use neutral text without generating styles from input', () => {
  for (const value of [undefined, null, '', '8K', 'constructor', '__proto__', '<span style=color:red>']) {
    assert.equal(resolutionStyle(value), RESOLUTION_STYLES.unknown);
    assert.equal(resolutionLabel(value), '⚪ Résolution inconnue');
  }
  assert.equal(resolutionLabel(2160), '🟣 4K');
});

test('disabling markers preserves the original label exactly and empty labels remain usable', () => {
  assert.equal(prefixResolutionLabel('[AD] Alkoscan', '1080', { colored: false }), '[AD] Alkoscan');
  assert.equal(prefixResolutionLabel('Alkoscan · 4K', '2160', { colored: false }), 'Alkoscan · 4K');
  assert.equal(prefixResolutionLabel('', '720'), '🟢 720p');
  assert.equal(prefixResolutionLabel('', '720', { colored: false }), '');
});
