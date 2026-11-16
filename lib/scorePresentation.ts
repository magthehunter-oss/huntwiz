/** Display the existing 0–100 suitability on the app's 0–10 scale. No new scoring. */
export function suitabilityText(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : `${Math.round(value / 10)}/10`;
}
