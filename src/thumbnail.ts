// Dark board previews shared by the dashboard cards and the Boards sidebar
// rows: rendered in the browser from each board's elements via Excalidraw's
// own exporter, with every color's lightness inverted (black strokes become
// light, pastel fills become dark) onto a near-black canvas. Image elements
// pass through untouched. Returns null for empty boards / export failures;
// callers keep a placeholder tile in that case.
import { exportToBlob } from "@excalidraw/excalidraw";
import type { NonDeleted } from "@excalidraw/excalidraw/element/types";
import type { StoredScene } from "./api";

/** Flip a hex color's lightness (HSL): #1e1e1e ↔ near-white, pastels ↔ dark tones. */
function invertLightness(color: unknown): string {
  if (typeof color !== "string") return "#1e1e1e";
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  let hex = m[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = 1 - (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * ((max + min) / 2) - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const mm = l - c / 2;
  const [rr, gg, bb] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  const toHex = (v: number) => Math.round((v + mm) * 255).toString(16).padStart(2, "0");
  return `#${toHex(rr)}${toHex(gg)}${toHex(bb)}`;
}

export async function boardThumbnail(scene: StoredScene): Promise<string | null> {
  const live = scene.elements.filter((e): e is NonDeleted<typeof e> => !e.isDeleted);
  if (!live.length) return null;
  const blob = await exportToBlob({
    elements: live.map((e) => ({
      ...e,
      strokeColor: invertLightness(e.strokeColor),
      backgroundColor: e.backgroundColor === "transparent" ? e.backgroundColor : invertLightness(e.backgroundColor),
    })),
    appState: { exportBackground: true, viewBackgroundColor: "#121212" },
    files: scene.files,
    mimeType: "image/png",
    maxWidthOrHeight: 560,
    exportPadding: 72,
  });
  return URL.createObjectURL(blob);
}
