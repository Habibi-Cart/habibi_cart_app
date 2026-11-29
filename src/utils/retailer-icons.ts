const retailerIcons = new Map([
  ['target', 'target.png'], ['walmart', 'walmart.ico'], ['menards', 'menards.jpg'],
  ['pokemoncenter', 'pokemon-center.ico'], ['academy', 'academy.png'],
  ['academysports', 'academy.png'], ['academysportsoutdoors', 'academy.png'],
  ['lowes', 'lowes.ico'], ['gamestop', 'gamestop.png'], ['bestbuy', 'best-buy.ico'],
  ['samsclub', 'sams-club.ico'], ['costco', 'costco.ico'], ['costcowholesale', 'costco.ico'],
]);

export function retailerIcon(retailer: string): string | undefined {
  const key = retailer.normalize('NFD').toLowerCase()
    .replace(/\.com\/?$/, '').replace(/\b(?:us|usa)\s*$/, '').replace(/[^a-z0-9]/g, '');
  const icon = retailerIcons.get(key);
  return icon ? '/assets/retailers/' + icon : undefined;
}
