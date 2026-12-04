const hosts = [ ['target.com', 'Target'], ['walmart.com', 'Walmart'], ['amazon.com', 'Amazon'], ['bestbuy.com', 'Best Buy'],
  ['pokemoncenter.com', 'Pokémon Center'], ['pokemoncenter.narvar.com', 'Pokémon Center'], ['menards.com', 'Menards'], ['nike.com', 'Nike'],
  ['costco.com', 'Costco'] ];
function retailerName(value) {
  const raw = String(value ?? '').trim();
  if (['em.pokemon.com', 'pokemoncenter.narvar.com'].includes(raw.toLowerCase())) return 'Pokémon Center';
  const key = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/\.com\/?$/, '').replace(/[ _.-]/g, '');
  return ({ target: 'Target', targetus: 'Target', pokemoncenter: 'Pokémon Center', pokemoncenterus: 'Pokémon Center',
    menards: 'Menards', walmart: 'Walmart', walmartus: 'Walmart', bestbuy: 'Best Buy', bestbuyus: 'Best Buy', amazon: 'Amazon', amazonus: 'Amazon',
    nike: 'Nike', nikeus: 'Nike', costco: 'Costco', costcowholesale: 'Costco', costcous: 'Costco' })[key] || raw;
}
module.exports = { hosts, retailerName };
