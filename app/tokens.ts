// Reads design tokens from the style sheet, so timing and color have one home.

const saved = new Map<string, string>();

/** A token that is the same in every look. */
export function token(name: string) {
  let value = saved.get(name);
  if (value === undefined) {
    value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    saved.set(name, value);
  }
  return value;
}

export function tokenMs(name: string) {
  const value = token(name);
  return parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
}
