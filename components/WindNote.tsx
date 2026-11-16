import React from 'react';
import { Text } from 'react-native';
import { Colors } from '../constants/Colors';
import { Type } from '../constants/Type';
import { ageText, windFreshness, type WindSource } from '../lib/windFreshness';

/**
 * How fresh the wind behind a score is, in one line. Stale wind is shown in the
 * warning color and says its age — a score is never presented as current when
 * the weather under it is not.
 */
export function WindNote({ source, at }: { source: WindSource | undefined; at: string | null | undefined }) {
  const f = windFreshness(source, at);
  return (
    <Text style={[Type.footnote, { color: f.stale || f.unavailable ? Colors.warning : Colors.secondaryLabel }]} accessibilityLiveRegion={f.stale ? 'polite' : undefined}>
      {f.text}
    </Text>
  );
}

/**
 * The movement forecast (camera forecast) is computed on the server from the
 * server's weather. When that weather is old, say so wherever those ratings show.
 */
export function ServerWeatherWarning({ issuedAt }: { issuedAt: string | null | undefined }) {
  const f = windFreshness('server', issuedAt);
  if (!issuedAt || !f.stale) return null;
  return (
    <Text style={[Type.footnote, { color: Colors.warning }]} accessibilityLiveRegion="polite">
      Camera forecasts are using a weather forecast issued {ageText(Date.now() - Date.parse(issuedAt))}. A newer one hasn't arrived, so wind-based ratings may be off.
    </Text>
  );
}
