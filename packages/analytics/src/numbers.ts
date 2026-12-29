export function sum(values: number[]): number {
  return values.reduce(
    (total, value) => total + (Number.isFinite(value) ? value : 0),
    0,
  );
}

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export { roundMoney as roundPercent };
