/** Round numbers for an axis, from zero or just under `min` to at least `max`, with four or five of them. */
export function nice(max: number, min = 0): number[] {
  const span = max - min;
  const power = 10 ** Math.floor(Math.log10(span || 1));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * power).find((s) => span / s <= 4) ?? power;
  const first = Math.floor(min / step + 1e-9);
  const last = Math.max(first + 1, Math.ceil(max / step - 1e-9));
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
}
