// Load libvips only for a raster image request. One worker per image is enough for thumbnails.
let processor: Promise<typeof import('sharp').default> | undefined;

export function imageProcessor() {
  processor ??= import('sharp').then(({ default: sharp }) => {
    sharp.cache(false);
    sharp.concurrency(1);
    return sharp;
  });
  return processor;
}
