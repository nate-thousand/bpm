/**
 * iPhones show one of these while the app opens, and white if none fits. Each
 * has to match a screen exactly. Made by scripts/launch-images.mjs: the record
 * where the app will draw it, so nothing jumps.
 * Width, height, pixels per point, and the height of the status bar.
 */
export const IPHONES = [
  [320, 568, 2, 20],
  [375, 667, 2, 20],
  [414, 736, 3, 20],
  [375, 812, 3, 50],
  [414, 896, 2, 48],
  [414, 896, 3, 48],
  [390, 844, 3, 47],
  [428, 926, 3, 47],
  [393, 852, 3, 59],
  [430, 932, 3, 59],
  [402, 874, 3, 62],
  [420, 912, 3, 68],
  [440, 956, 3, 62],
] as const;

export const launchImages = IPHONES.map(([width, height, scale]) => ({
  url: `/launch/${width}x${height}@${scale}.png`,
  media: `(device-width: ${width}px) and (device-height: ${height}px) and (-webkit-device-pixel-ratio: ${scale}) and (orientation: portrait)`,
}));
