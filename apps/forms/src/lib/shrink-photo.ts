/**
 * Makes a photo small enough for a field's per-file limit (#4114), so a phone
 * photo of a certificate (often 4–8 MB) can be uploaded instead of refused.
 *
 * - The copy keeps the photo's pixel size; only the JPEG quality changes, so
 *   small print stays as sharp as the camera took it. It is saved at quality
 *   0.85, then 0.7 if that is still over the limit.
 * - `createImageBitmap` is called with no options. Its default orientation,
 *   "from-image", applies the photo's EXIF rotation; naming that value is
 *   avoided because older Safari has the option but not the value.
 * - The photo is read at full size. The spec resizes after decoding and makes
 *   no promise about memory, so `resizeWidth`/`resizeHeight` would not reliably
 *   save any. At full size a 12-megapixel photo needs about 48 MB for the
 *   bitmap and 48 MB for the canvas; both are freed as soon as they are done
 *   with.
 * - Re-encoding drops the photo's metadata, including any GPS location.
 *
 * Only a "fit" result carries a file. On "too-big" or "failed" the caller
 * refuses the photo as it would without shrinking. Once `signal` is aborted
 * (the person cancelled the photo), it stops before drawing or the next
 * encode and returns undefined, so the next photo can start.
 */

/**
 * How it went, and the size in bytes of the smallest copy made (0 when none
 * was), so it can be counted.
 */
export type ShrinkResult =
  | { outcome: "fit"; size: number; file: File }
  | { outcome: "too-big" | "failed"; size: number; file?: undefined };

const JPEG_QUALITIES = [0.85, 0.7];
export const FAILED: ShrinkResult = { outcome: "failed", size: 0 };

export async function shrinkPhoto(
  file: File,
  limit: number,
  signal?: AbortSignal,
): Promise<ShrinkResult | undefined> {
  if (typeof createImageBitmap !== "function") return FAILED;

  const canvas = document.createElement("canvas");
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    if (signal?.aborted) return undefined;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;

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
      if (signal?.aborted) return undefined;
      const blob = await toJpeg(canvas, quality);
      // A failed encode after one that was too big still made a copy, so
      // its size is kept: 0 would say none was made.
      if (!blob)
        return Number.isFinite(smallest)
          ? { outcome: "failed", size: smallest }
          : FAILED;
      if (blob.size <= limit) {
        return {
          outcome: "fit",
          size: blob.size,
          file: new File([blob], jpgName(file), {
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

/**
 * "IMG_1234.JPEG" → "IMG_1234.jpg"; a name with no extension gets ".jpg". A
 * PNG keeps "png" in the name ("certificate.png" → "certificate-png.jpg"), so
 * its copy can't take the name of a JPEG picked with it and leave two rows
 * that read the same.
 */
const jpgName = (file: File) => {
  const base = file.name.replace(/\.[^.]*$/, "");
  return file.type === "image/png" ? `${base}-png.jpg` : `${base}.jpg`;
};
