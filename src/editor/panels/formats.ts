/** How values are written beside the controls. */

const turkish = (value: number, least: number, most: number): string =>
  value.toLocaleString('tr-TR', { minimumFractionDigits: least, maximumFractionDigits: most });

/** A whole number with its minus sign in front of everything, as in −%34. */
function whole(value: number, write: (size: number) => string): string {
  const rounded = Math.round(value);
  return rounded < 0 ? `−${write(-rounded)}` : write(rounded);
}

export const percent = (value: number): string => whole(value * 100, (size) => `%${size}`);
export const seconds = (value: number): string => `${turkish(value, 1, 1)} sn`;
export const degrees = (value: number): string => whole(value, (size) => `${size}°`);
export const times = (value: number): string => `${turkish(value, 0, 2)}×`;

/** For values that go both ways from a middle. */
export const signed = (value: number): string => (Math.round(value * 100) > 0 ? '+' : '') + whole(value * 100, String);

const HUES = ['Kırmızı', 'Turuncu', 'Sarı', 'Yeşil', 'Yeşil', 'Su yeşili', 'Turkuaz', 'Mavi', 'Mavi', 'Mor', 'Pembe', 'Gül'];

/** Names say more about a colour than degrees. */
export const hueName = (hue: number): string => HUES[Math.round(hue / 30) % HUES.length]!;
