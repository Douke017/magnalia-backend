import sharp from 'sharp';
import type { StepRegion } from '../domain/booklet-evaluation.types.js';

// Keep the full width so fractions and equalities aren't truncated. Mapping
// the crop back to the original page makes repeated lines distinguishable.
export async function radicalCrop(
  bytes: Buffer,
  regions: readonly StepRegion[],
  view: 'contrast' | 'color',
) {
  if (!regions.length) return;
  const image = sharp(bytes, { limitInputPixels: 24_000_000 });
  const metadata = await image.metadata();
  const { width, height } = metadata;
  if (
    !width ||
    !height ||
    (metadata.orientation ?? 1) !== 1 ||
    (metadata.format !== 'jpeg' && metadata.format !== 'png')
  )
    return;
  const top = Math.max(
    0,
    Math.floor(((Math.min(...regions.map((r) => r.y)) - 30) * height) / 1000),
  );
  const end = Math.min(
    height,
    Math.ceil(
      ((Math.max(...regions.map((r) => r.y + r.alto)) + 30) * height) / 1000,
    ),
  );
  const span = end - top;
  const size = view === 'contrast' ? 1800 : 1450;
  const crop = image
    .extract({ left: 0, top, width, height: span })
    .resize({ width: size, height: size, fit: 'inside' });
  if (view === 'contrast') crop.greyscale().normalise();
  const mapY = (y: number) => Math.round((top * 1000 + y * span) / height);
  return {
    bytes: await crop.png().toBuffer(),
    toPage(region: StepRegion): StepRegion {
      const y = mapY(region.y);
      return { ...region, y, alto: mapY(region.y + region.alto) - y };
    },
  };
}
