import { SHARE_CARD_HEIGHT, SHARE_CARD_WIDTH, SHARE_PIXEL_RATIO } from "./share-card-constants";
import { capturePoster } from "./variants/PosterCanvas";

async function waitForFonts(): Promise<void> {
  if (typeof document === "undefined") return;
  const fontSet = (document as any).fonts;
  if (!fontSet || typeof fontSet.ready?.then !== "function") return;
  try {
    await fontSet.ready;
  } catch {
    // ignore — we still attempt capture with fallback fonts
  }
}

export interface CaptureOptions {
  pixelRatio?: number;
}

export async function captureShareCard(
  node: HTMLElement,
  options: CaptureOptions = {},
): Promise<Blob | null> {
  if (typeof window === "undefined" || !node) return null;
  const pixelRatio = options.pixelRatio ?? SHARE_PIXEL_RATIO;
  const poster = node.querySelector<HTMLCanvasElement>("canvas[data-poster]");
  if (poster) return capturePoster(poster, pixelRatio);
  await waitForFonts();
  // Give the browser one frame so the newly mounted card paints fully.
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

  const { toBlob, toPng } = await import("html-to-image");

  // Read actual size from the node (supports variant-specific dimensions)
  const w = node.offsetWidth || SHARE_CARD_WIDTH;
  const h = node.offsetHeight || SHARE_CARD_HEIGHT;

  const htmlToImageOptions = {
    pixelRatio,
    cacheBust: true,
    width: w,
    height: h,
    style: {
      width: `${w}px`,
      height: `${h}px`,
    },
    skipFonts: false,
    filter: (n: any) =>
      !(n instanceof HTMLElement) || n.dataset?.screenshotExclude !== "true",
  };

  try {
    const blob = await toBlob(node, htmlToImageOptions);
    if (blob) return blob;
  } catch {
    // fall through to PNG data URL path
  }
  try {
    const dataUrl = await toPng(node, htmlToImageOptions);
    if (!dataUrl) return null;
    const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), char => char.charCodeAt(0));
    return new Blob([bytes], { type: "image/png" });
  } catch {
    return null;
  }
}

export function downloadBlobAsFile(blob: Blob, filename: string): boolean {
  if (typeof window === "undefined" || !blob) return false;
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}
