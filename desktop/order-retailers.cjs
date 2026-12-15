const hosts = [
  ['target.com', 'Target'], ['walmart.com', 'Walmart'], ['amazon.com', 'Amazon'], ['bestbuy.com', 'Best Buy'],
  ['pokemoncenter.com', 'Pokémon Center'], ['pokemoncenter.narvar.com', 'Pokémon Center'], ['menards.com', 'Menards'], ['nike.com', 'Nike'],
  ['costco.com', 'Costco'],
  ['gamestop.com', 'GameStop'], ['topps.com', 'Topps'], ['playstation.com', 'PlayStation Direct'],
  ['footlocker.com', 'Foot Locker'], ['champssports.com', 'Champs Sports'], ['jdsports.com', 'JD Sports'],
  ['finishline.com', 'Finish Line'], ['fanatics.com', 'Fanatics'], ['p-bandai.com', 'Premium Bandai'],
  ['samsclub.com', "Sam's Club"], ['popmart.com', 'POP MART'], ['kith.com', 'Kith'],
  ['dickssportinggoods.com', "Dick's Sporting Goods"], ['dcsg.com', "Dick's Sporting Goods"],
  ['newegg.com', 'Newegg'], ['microcenter.com', 'Micro Center'], ['barnesandnoble.com', 'Barnes & Noble'],
  ['adidas.com', 'Adidas'], ['newbalance.com', 'New Balance'], ['hibbett.com', 'Hibbett'],
  ['snipesusa.com', 'Snipes'], ['shoepalace.com', 'Shoe Palace'], ['lego.com', 'LEGO'],
  ['mattel.com', 'Mattel Creations'], ['funko.com', 'Funko']
];

const RETAILER_ALIASES = {
  target: 'Target', targetus: 'Target', targetonline: 'Target', targetship: 'Target', targetshipping: 'Target', targetstore: 'Target', targetpickup: 'Target',
  pokemoncenter: 'Pokémon Center', pokemoncenterus: 'Pokémon Center', pokemoncenterca: 'Pokémon Center', pkc: 'Pokémon Center',
  menards: 'Menards',
  walmart: 'Walmart', walmartus: 'Walmart', walmartca: 'Walmart', walmartonline: 'Walmart',
  bestbuy: 'Best Buy', bestbuyus: 'Best Buy', bestbuyca: 'Best Buy', bestbuyonline: 'Best Buy',
  amazon: 'Amazon', amazonus: 'Amazon', amazonca: 'Amazon',
  nike: 'Nike', nikeus: 'Nike', snkrs: 'Nike',
  costco: 'Costco', costcowholesale: 'Costco', costcous: 'Costco',
  gamestop: 'GameStop', gamestopus: 'GameStop',
  topps: 'Topps', toppsus: 'Topps',
  playstation: 'PlayStation Direct', playstationdirect: 'PlayStation Direct', psdirect: 'PlayStation Direct', directplaystation: 'PlayStation Direct',
  footlocker: 'Foot Locker', footlockerus: 'Foot Locker',
  champssports: 'Champs Sports', champs: 'Champs Sports',
  jdsports: 'JD Sports', jdsportsus: 'JD Sports',
  finishline: 'Finish Line',
  fanatics: 'Fanatics',
  pbandai: 'Premium Bandai', premiumbandai: 'Premium Bandai',
  samsclub: "Sam's Club",
  popmart: 'POP MART', popmartus: 'POP MART',
  kith: 'Kith',
  dickssportinggoods: "Dick's Sporting Goods", dcsg: "Dick's Sporting Goods", dicks: "Dick's Sporting Goods",
  newegg: 'Newegg',
  microcenter: 'Micro Center',
  barnesandnoble: 'Barnes & Noble',
  adidas: 'Adidas', adidasus: 'Adidas',
  newbalance: 'New Balance',
  hibbett: 'Hibbett',
  snipes: 'Snipes', snipesusa: 'Snipes',
  shoepalace: 'Shoe Palace',
  lego: 'LEGO',
  mattel: 'Mattel Creations', mattelcreations: 'Mattel Creations',
  funko: 'Funko'
};

function retailerName(value) {
  const raw = String(value ?? '').trim();
  const lower = raw.toLowerCase();
  if (['em.pokemon.com', 'pokemoncenter.narvar.com'].includes(lower)) return 'Pokémon Center';
  const hostMatch = hosts.find(([host]) => lower === host || lower.endsWith(`.${host}`));
  if (hostMatch) return hostMatch[1];
  const key = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/^(?:https?:\/\/)?(?:www\.)?/, '')
    .replace(/\.(?:com|net|org)\/?$/, '')
    .replace(/[ _.'’-]/g, '');
  return RETAILER_ALIASES[key] || raw;
}

function normalizeOrderNumber(value) {
  return String(value ?? '').trim().replace(/^#+/, '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
}

function orderMatchKey(retailer, orderNumber) {
  const r = retailerName(retailer).toLowerCase();
  const num = normalizeOrderNumber(orderNumber);
  return r && num ? `${r}|${num}` : '';
}

module.exports = { hosts, retailerName, normalizeOrderNumber, orderMatchKey };
