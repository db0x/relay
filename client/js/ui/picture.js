// Profile pictures: pick, crop, scale down - the pattern of Ho!!
// (client/js/ui/avatar.js there).
//
// The original never leaves the device - a phone photo has megabytes. The
// browser crops it to a square from the middle and scales it to 128 px; as
// WebP that is a few kilobytes, which the server checks once more
// (server/avatars.js).

const SIZE = 128;

/** Opens the file picker; resolves to a small data: URL, or null. */
export function pickPicture() {
  return new Promise((ok) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/gif';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return ok(null);
      try { ok(await downscale(file)); } catch { ok(null); }
    };
    input.click();
  });
}

async function downscale(file) {
  const image = await createImageBitmap(file);
  const edge = Math.min(image.width, image.height);
  const cv = document.createElement('canvas');
  cv.width = cv.height = SIZE;
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, SIZE, SIZE);
  image.close?.();
  const webp = cv.toDataURL('image/webp', 0.85);
  // Safari cannot write WebP and returns PNG instead - JPEG is smaller.
  return webp.startsWith('data:image/webp') ? webp : cv.toDataURL('image/jpeg', 0.85);
}
