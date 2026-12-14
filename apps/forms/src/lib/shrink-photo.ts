/**
 * Makes a photo small enough for a field's per-file limit (#4114), so a phone
 * photo of a certificate (often 4–8 MB) can be uploaded instead of refused.
 *
 * - The long edge is scaled to at most 2,400 px (never enlarged) and saved as
 *   a JPEG at quality 0.85, then 0.7 if that is still over the limit.
 * - `createImageBitmap` is called with no options. Its default orientation,
 *   "from-image", applies the photo's EXIF rotation; naming that value is
 *   avoided because older Safari has the option but not the value.
 * - The photo is read at full size. The spec resizes after decoding and makes
 *   no promise about memory, so `resizeWidth`/`resizeHeight` would not reliably
 *   save any. The bitmap and canvas are freed as soon as they are done with.
 * - Re-encoding drops the photo's metadata, including any GPS location.
 *
 * Only a "fit" result carries a file. On "too-big" or "failed" the caller
 * refuses the photo as it would without shrinking.
 */

/**
 * How it went, and the size in bytes of the smallest copy made (0 when none
 * was), so it can be counted.
 */
export type ShrinkResult =
  | { outcome: "fit"; size: number; file: File }
  | { outcome: "too-big" | "failed"; size: number; file?: undefined };

const MAX_EDGE_PX = 2400;
const JPEG_QUALITIES = [0.85, 0.7];
const FAILED: ShrinkResult = { outcome: "failed", size: 0 };

export async function shrinkPhoto(
  file: File,
  limit: number,
): Promise<ShrinkResult> {
  if (typeof createImageBitmap !== "function") return FAILED;

  const canvas = document.createElement("canvas");
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(
      1,
      MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height),
    );
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);

    const context = canvas.getContext("2d");
    if (!context) return FAILED;
    // JPEG has no transparency, so a transparent part of a PNG would turn
    // black. Paint it white, like paper.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    bitmap = undefined;

    let smallest = Infinity;
    for (const quality of JPEG_QUALITIES) {
      const blob = await toJpeg(canvas, quality);
      if (!blob) return FAILED;
      if (blob.size <= limit) {
        return {
          outcome: "fit",
          size: blob.size,
          file: new File([blob], jpgName(file.name), {
            type: "image/jpeg",
            lastModified: file.lastModified,
          }),
        };
      }
      smallest = Math.min(smallest, blob.size);
    }
    return { outcome: "too-big", size: smallest };
  } catch {
    return FAILED;
  } finally {
    bitmap?.close();
    // A zero-size canvas lets the browser release its pixel memory now.
    canvas.width = 0;
    canvas.height = 0;
  }
}

const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", quality),
  );

/** "scan.png" → "scan.jpg"; a name with no extension gets ".jpg" added. */
const jpgName = (name: string) => `${name.replace(/\.[^.]*$/, "")}.jpg`;
