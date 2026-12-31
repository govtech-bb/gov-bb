import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shrinkPhoto } from "./shrink-photo";

const MB = 1024 * 1024;
const LIMIT = 5 * MB;

/** A stand-in for the decoded photo: jsdom cannot decode images. */
const fakeBitmap = (width: number, height: number) => ({
  width,
  height,
  close: vi.fn(),
});

const photo = (name = "IMG_1234.jpg", type = "image/jpeg") =>
  new File([new Uint8Array(16)], name, { type, lastModified: 1_700_000_000 });

describe("shrinkPhoto", () => {
  let bitmap: ReturnType<typeof fakeBitmap>;
  let context: {
    fillStyle: string;
    fillRect: ReturnType<typeof vi.fn>;
    drawImage: ReturnType<typeof vi.fn>;
  };
  /** Canvas size and quality at each encode, in order. */
  let encodes: { width: number; height: number; quality: number | undefined }[];
  /** How many bytes the fake encoder returns for a given quality. */
  let bytesAt: (quality: number | undefined) => number | null;

  beforeEach(() => {
    bitmap = fakeBitmap(4032, 3024);
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => bitmap),
    );
    context = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as RenderingContext,
    );
    encodes = [];
    bytesAt = () => 2 * MB;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      function (this: HTMLCanvasElement, callback, type, quality) {
        encodes.push({ width: this.width, height: this.height, quality });
        const bytes = bytesAt(quality);
        callback(
          bytes === null ? null : new Blob([new Uint8Array(bytes)], { type }),
        );
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps the pixel size of a landscape photo", async () => {
    await shrinkPhoto(photo(), LIMIT);

    expect(encodes[0]).toMatchObject({ width: 4032, height: 3024 });
  });

  it("keeps the pixel size of a portrait photo", async () => {
    bitmap = fakeBitmap(3024, 4032);

    await shrinkPhoto(photo(), LIMIT);

    expect(encodes[0]).toMatchObject({ width: 3024, height: 4032 });
  });

  it("returns a JPEG under the limit from the first try at quality 0.85", async () => {
    const result = await shrinkPhoto(photo(), LIMIT);

    expect(encodes.map((e) => e.quality)).toEqual([0.85]);
    expect(result.outcome).toBe("fit");
    expect(result.file).toBeInstanceOf(File);
    expect(result.file?.type).toBe("image/jpeg");
    expect(result.file?.size).toBe(2 * MB);
    expect(result.size).toBe(2 * MB);
  });

  it("tries once more at quality 0.7 when 0.85 is still over the limit", async () => {
    bytesAt = (quality) => (quality === 0.85 ? 6 * MB : 4 * MB);

    const result = await shrinkPhoto(photo(), LIMIT);

    expect(encodes.map((e) => e.quality)).toEqual([0.85, 0.7]);
    expect(result.file?.size).toBe(4 * MB);
  });

  it("accepts a result exactly at the limit, as the upload's size check does", async () => {
    bytesAt = () => LIMIT;

    expect((await shrinkPhoto(photo(), LIMIT)).outcome).toBe("fit");
  });

  it("says it is still too big, with the smallest size it reached, when both tries are over", async () => {
    bytesAt = (quality) => (quality === 0.85 ? 7 * MB : 6 * MB);

    expect(await shrinkPhoto(photo(), LIMIT)).toEqual({
      outcome: "too-big",
      size: 6 * MB,
    });
  });

  it("names the result .jpg, keeping the rest of the name", async () => {
    expect((await shrinkPhoto(photo("IMG_1234.JPEG"), LIMIT))?.file?.name).toBe(
      "IMG_1234.jpg",
    );
    expect((await shrinkPhoto(photo("certificate"), LIMIT))?.file?.name).toBe(
      "certificate.jpg",
    );
  });

  // A PNG's copy must not take the name of a JPEG picked with it: two rows
  // would both read "Remove certificate.jpg" (#4114).
  it("keeps png in the name of a PNG's copy", async () => {
    expect(
      (await shrinkPhoto(photo("certificate.png", "image/png"), LIMIT))?.file
        ?.name,
    ).toBe("certificate-png.jpg");
    expect(
      (await shrinkPhoto(photo("scan", "image/png"), LIMIT))?.file?.name,
    ).toBe("scan-png.jpg");
  });

  // JPEG has no transparency: a transparent pixel in a PNG would turn black.
  it("paints a white background before drawing the photo", async () => {
    await shrinkPhoto(photo("scan.png", "image/png"), LIMIT);

    expect(context.fillStyle).toBe("#ffffff");
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 4032, 3024);
    expect(context.fillRect.mock.invocationCallOrder[0]).toBeLessThan(
      context.drawImage.mock.invocationCallOrder[0],
    );
  });

  const FAILED = { outcome: "failed", size: 0 };

  it("fails when the browser has no createImageBitmap", async () => {
    vi.stubGlobal("createImageBitmap", undefined);

    expect(await shrinkPhoto(photo(), LIMIT)).toEqual(FAILED);
  });

  it("fails when the browser cannot read the image", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new DOMException("bad image", "InvalidStateError");
      }),
    );

    expect(await shrinkPhoto(photo(), LIMIT)).toEqual(FAILED);
  });

  it("fails when the canvas has no 2D context", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);

    expect(await shrinkPhoto(photo(), LIMIT)).toEqual(FAILED);
    expect(bitmap.close).toHaveBeenCalled();
  });

  it("fails when the browser cannot encode the JPEG", async () => {
    bytesAt = () => null;

    expect(await shrinkPhoto(photo(), LIMIT)).toEqual(FAILED);
  });

  // after_kb is the smallest copy made; 0 means none was.
  it("keeps the size of the copy it made when the next encode fails", async () => {
    bytesAt = (quality) => (quality === 0.85 ? 6 * MB : null);

    expect(await shrinkPhoto(photo(), LIMIT)).toEqual({
      outcome: "failed",
      size: 6 * MB,
    });
  });

  describe("when the photo is cancelled", () => {
    it("stops after reading it, before drawing or encoding", async () => {
      const run = new AbortController();
      let finishDecode: () => void = () => {};
      vi.stubGlobal(
        "createImageBitmap",
        vi.fn(
          () =>
            new Promise((resolve) => (finishDecode = () => resolve(bitmap))),
        ),
      );

      const result = shrinkPhoto(photo(), LIMIT, run.signal);
      run.abort();
      finishDecode();

      expect(await result).toBeUndefined();
      expect(context.drawImage).not.toHaveBeenCalled();
      expect(encodes).toEqual([]);
      expect(bitmap.close).toHaveBeenCalled();
    });

    it("stops before the next encode", async () => {
      const run = new AbortController();
      bytesAt = (quality) => {
        if (quality === 0.85) run.abort();
        return 6 * MB;
      };

      expect(await shrinkPhoto(photo(), LIMIT, run.signal)).toBeUndefined();
      expect(encodes.map((e) => e.quality)).toEqual([0.85]);
    });
  });

  it("frees the decoded photo whether it fits or not", async () => {
    await shrinkPhoto(photo(), LIMIT);
    expect(bitmap.close).toHaveBeenCalledTimes(1);

    bitmap = fakeBitmap(4032, 3024);
    bytesAt = () => 6 * MB;
    await shrinkPhoto(photo(), LIMIT);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["fit", () => 2 * MB],
    ["too-big", () => 6 * MB],
    ["failed", () => null],
  ] as const)("empties the canvas when it is done (%s)", async (_, bytes) => {
    bytesAt = bytes;
    const make = document.createElement.bind(document);
    let canvas: HTMLCanvasElement | undefined;
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = make(tag);
      if (tag === "canvas") canvas = el as HTMLCanvasElement;
      return el;
    }) as typeof document.createElement);

    await shrinkPhoto(photo(), LIMIT);

    expect(canvas).toMatchObject({ width: 0, height: 0 });
  });
});
