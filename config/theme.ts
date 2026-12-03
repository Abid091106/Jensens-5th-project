// One palette for the map and the panels. Map layers take RGB arrays; CSS takes the hex strings.

export const THEME = {
  // near-black neutral, no blue cast
  bg: "#07080a",
  sea: "#07080a",
  land: "#131417",
  landEdge: "#2b2d32",
  border: "#23252a",
  graticule: "#141518",
  panel: "rgba(14, 15, 18, 0.82)",
  panelBorder: "rgba(255, 255, 255, 0.07)",
  text: "#f2f3f5",
  textDim: "#9a9ca3",
  textFaint: "#6a6c73",

  // interference ramp, low share to high share: dark neutral to orange
  ramp: ["#3b3d44", "#7d5a43", "#c4622f", "#ff6a2b", "#ff8f57"],
  // muted amber for the sun and aurora
  sun: "#d9a64a",
  sunStrong: "#f2c66d",
  // official notices
  notice: "#7fe3c4",
  // sources
  source: "#f2f3f5",
  // verdict colours: one orange, one mint, amber for the sun
  ok: "#7fe3c4",
  warn: "#f0a23a",
  bad: "#ff6a2b",
  natural: "#d9a64a",
} as const;

export const RAMP_RGB: [number, number, number][] = [
  [59, 61, 68],
  [125, 90, 67],
  [196, 98, 47],
  [255, 106, 43],
  [255, 143, 87],
];

/** Share of aircraft with poor accuracy (0..1) to colour. Stops at 0, 0.1, 0.25, 0.5, 1. */
export function shareToRgb(share: number): [number, number, number] {
  const stops = [0, 0.1, 0.25, 0.5, 1];
  const s = Math.max(0, Math.min(1, share));
  for (let i = 1; i < stops.length; i++) {
    if (s <= stops[i]) {
      const t = (s - stops[i - 1]) / (stops[i] - stops[i - 1]);
      const a = RAMP_RGB[i - 1];
      const b = RAMP_RGB[i];
      return [
        Math.round(a[0] + (b[0] - a[0]) * t),
        Math.round(a[1] + (b[1] - a[1]) * t),
        Math.round(a[2] + (b[2] - a[2]) * t),
      ];
    }
  }
  return RAMP_RGB[RAMP_RGB.length - 1];
}
