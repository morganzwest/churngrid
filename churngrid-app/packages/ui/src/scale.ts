/** Round numbers for an axis, from zero to at least `max`, with four or five of them. */
export function nice(max: number): number[] {
  const power = 10 ** Math.floor(Math.log10(max || 1));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * power).find((s) => max / s <= 4) ?? power;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => Number((i * step).toPrecision(12)));
}
