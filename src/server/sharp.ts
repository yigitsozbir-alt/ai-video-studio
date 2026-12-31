import sharp from 'sharp';

// It would keep the last files open, and Windows does not delete what is open.
// Nothing here needs the same picture twice.
sharp.cache(false);

export { sharp };
