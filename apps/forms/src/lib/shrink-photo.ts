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
 * Returns null whenever the browser can't do this, or the result is still too
 * big: the caller then refuses the file as it would without shrinking.
 */

const MAX_EDGE_PX = 2400;
const JPEG_QUALITIES = [0.85, 0.7];

export async function shrinkPhoto(
  file: File,
  limit: number,
): Promise<File | null> {
  if (typeof createImageBitmap !== "function") return null;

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
    if (!context) return null;
    // JPEG has no transparency, so a transparent part of a PNG would turn
    // black. Paint it white, like paper.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    bitmap = undefined;

    for (const quality of JPEG_QUALITIES) {
      const blob = await toJpeg(canvas, quality);
      if (!blob) return null;
      if (blob.size <= limit) {
        return new File([blob], jpgName(file.name), {
          type: "image/jpeg",
          lastModified: file.lastModified,
        });
      }
    }
    return null;
  } catch {
    return null;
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
