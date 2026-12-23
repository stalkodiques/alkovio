// Browser-safe presentation data shared by the addon and its settings preview.
// Colored Unicode markers work as text; native Nuvio card colors remain its own.
export const RESOLUTION_STYLES = Object.freeze({
  '2160': Object.freeze({ resolution: '2160', label: '4K', marker: '🟣', color: '#b989ff' }),
  '1440': Object.freeze({ resolution: '1440', label: '1440p', marker: '🟠', color: '#fb923c' }),
  '1080': Object.freeze({ resolution: '1080', label: '1080p', marker: '🔵', color: '#60a5fa' }),
  '720': Object.freeze({ resolution: '720', label: '720p', marker: '🟢', color: '#4ade80' }),
  '480': Object.freeze({ resolution: '480', label: '480p', marker: '🟡', color: '#facc15' }),
  unknown: Object.freeze({ resolution: 'unknown', label: 'Résolution inconnue', marker: '⚪', color: '#94a3b8' }),
});

export function resolutionStyle(resolution) {
  const key = String(resolution ?? 'unknown');
  return Object.hasOwn(RESOLUTION_STYLES, key) ? RESOLUTION_STYLES[key] : RESOLUTION_STYLES.unknown;
}

export function resolutionLabel(resolution, { colored = true } = {}) {
  const style = resolutionStyle(resolution);
  return colored ? `${style.marker} ${style.label}` : style.label;
}

export function prefixResolutionLabel(label, resolution, { colored = true } = {}) {
  const text = String(label ?? '');
  if (!colored) return text;
  return [resolutionLabel(resolution), text].filter(Boolean).join(' · ');
}
