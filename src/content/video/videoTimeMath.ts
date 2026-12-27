export function normalizeVideoTime(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export function approximatelyEqualVideoTime(
  left: number,
  right: number,
  tolerance: number
): boolean {
  return Math.abs(normalizeVideoTime(left) - normalizeVideoTime(right)) <= tolerance;
}

export function formatPanelTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const fields = [Math.floor(whole / 60) % 60, whole % 60];
  if (whole >= 3600) fields.unshift(Math.floor(whole / 3600));
  return fields.map((n) => String(n).padStart(2, '0')).join(':');
}
