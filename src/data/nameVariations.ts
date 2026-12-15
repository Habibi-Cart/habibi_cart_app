import { FIRST_NAMES_MASCULINE, FIRST_NAMES_FEMININE, FIRST_NAMES_NEUTRAL, LAST_NAMES } from './sampleData';
import { applyNameControls, hasNameControls, assertNameListCapacity, type NameControls } from '../utils/nameControls';
import { shuffle } from '../utils/addressVariations';
import { NICKNAME_RELATIONSHIPS } from './nicknames/relationships';
export type NameGender = 'masculine' | 'feminine' | 'mixed';
export interface NameConfiguration { mode: 'random' | 'smart'; gender: NameGender; firstName: string; lastName: string; sameInitial: boolean; components?: NameControls }
type Family = { gender: Exclude<NameGender, 'mixed'>; nicknames: string[]; spellings: string[] };
export const NAME_FAMILIES: Record<string, Family> = {
  daniel: { gender: 'masculine', nicknames: ['Dan', 'Danny', 'Dani'], spellings: ['Danial', 'Danyal'] },
  patricia: { gender: 'feminine', nicknames: ['Pat', 'Patty', 'Patti', 'Trish', 'Trisha', 'Patsy'], spellings: ['Patrizia'] },
  patrick: { gender: 'masculine', nicknames: ['Pat', 'Paddy', 'Rick'], spellings: ['Patric', 'Padraig'] },
  richard: { gender: 'masculine', nicknames: ['Rich', 'Rick', 'Ricky', 'Dick', 'Richie'], spellings: ['Ricardo'] },
  charles: { gender: 'masculine', nicknames: ['Charlie', 'Chuck', 'Chas'], spellings: ['Carl', 'Karl'] },
  christopher: { gender: 'masculine', nicknames: ['Chris', 'Kit'], spellings: ['Kristopher', 'Cristopher'] },
  nicholas: { gender: 'masculine', nicknames: ['Nick', 'Nicky', 'Cole'], spellings: ['Nicolas', 'Nikolas'] },
  andrew: { gender: 'masculine', nicknames: ['Andy', 'Drew'], spellings: ['Andrei', 'Andrey'] },
  anthony: { gender: 'masculine', nicknames: ['Tony', 'Ant'], spellings: ['Antony', 'Antonio'] },
  benjamin: { gender: 'masculine', nicknames: ['Ben', 'Benny', 'Benji'], spellings: ['Binyamin'] },
  edward: { gender: 'masculine', nicknames: ['Ed', 'Eddie', 'Ted', 'Teddy', 'Ned'], spellings: ['Eduard', 'Eduardo'] },
  samuel: { gender: 'masculine', nicknames: ['Sam', 'Sammy'], spellings: ['Samuell'] },
  theodore: { gender: 'masculine', nicknames: ['Theo', 'Ted', 'Teddy'], spellings: ['Theodor'] },
  alexandra: { gender: 'feminine', nicknames: ['Alex', 'Lexi', 'Allie', 'Sandy'], spellings: ['Aleksandra'] },
  charlotte: { gender: 'feminine', nicknames: ['Charlie', 'Lottie', 'Char'], spellings: ['Carlotta'] },
  eleanor: { gender: 'feminine', nicknames: ['Ellie', 'Ella', 'Nell', 'Nora'], spellings: ['Elinor'] },
  victoria: { gender: 'feminine', nicknames: ['Vicky', 'Vicki', 'Tori'], spellings: ['Viktoria'] },
  isabella: { gender: 'feminine', nicknames: ['Bella', 'Izzy', 'Isa'], spellings: ['Isabelle', 'Isabel'] },
  madeline: { gender: 'feminine', nicknames: ['Maddie', 'Maddy'], spellings: ['Madeleine', 'Madelyn'] },
  samantha: { gender: 'feminine', nicknames: ['Sam', 'Sammy'], spellings: ['Samanta'] },
  susan: { gender: 'feminine', nicknames: ['Sue', 'Susie', 'Suzy'], spellings: ['Suzanne', 'Susanne'] },
  stephanie: { gender: 'feminine', nicknames: ['Steph', 'Steffi'], spellings: ['Stefanie'] },
  christine: { gender: 'feminine', nicknames: ['Chris', 'Chrissy', 'Tina'], spellings: ['Kristine', 'Christina'] },
  william: { gender: 'masculine', nicknames: ['Will', 'Bill', 'Billy', 'Liam'], spellings: ['Willem', 'Wilhelm'] },
  robert: { gender: 'masculine', nicknames: ['Rob', 'Bob', 'Bobby', 'Robbie'], spellings: ['Roberto'] },
  james: { gender: 'masculine', nicknames: ['Jim', 'Jimmy', 'Jamie'], spellings: ['Jaime'] },
  michael: { gender: 'masculine', nicknames: ['Mike', 'Mikey'], spellings: ['Micheal', 'Mikael'] },
  thomas: { gender: 'masculine', nicknames: ['Tom', 'Tommy'], spellings: ['Tomas'] },
  joseph: { gender: 'masculine', nicknames: ['Joe', 'Joey'], spellings: ['Josef'] },
  alexander: { gender: 'masculine', nicknames: ['Alex', 'Al', 'Xander'], spellings: ['Aleksander'] },
  elizabeth: { gender: 'feminine', nicknames: ['Liz', 'Beth', 'Lizzie', 'Eliza'], spellings: ['Elisabeth'] },
  katherine: { gender: 'feminine', nicknames: ['Kate', 'Katie', 'Kathy'], spellings: ['Catherine', 'Katharine'] },
  rebecca: { gender: 'feminine', nicknames: ['Becca', 'Becky'], spellings: ['Rebekah'] },
  jennifer: { gender: 'feminine', nicknames: ['Jen', 'Jenny'], spellings: ['Jenifer'] },
  margaret: { gender: 'feminine', nicknames: ['Maggie', 'Meg', 'Peggy'], spellings: ['Marguerite'] },
  sarah: { gender: 'feminine', nicknames: ['Sally'], spellings: ['Sara'] },
  david: { gender: 'masculine', nicknames: ['Dave', 'Davy'], spellings: ['Dawid'] },
  leonardo: { gender: 'masculine', nicknames: ['Leo', 'Leon', 'Lenny'], spellings: ['Leonard'] },
  ali: { gender: 'masculine', nicknames: ['Al'], spellings: ['Aly'] },
  jonathan: { gender: 'masculine', nicknames: ['Jon', 'Johnny', 'John', 'Nathan'], spellings: ['Johnathan', 'Johnathon'] }
};
const EXTRA_SURNAMES = [
  'Hughes', 'Howard', 'Harrison', 'Hamilton', 'Hayes', 'Henderson', 'Hoffman', 'Holland', 'Hopkins', 'Hawkins', 'Henry', 'Hudson', 'Hunt', 'Hunter', 'Hanson', 'Harper', 'Hart', 'Harvey', 'Holmes', 'Higgins', 'Harold',
  'Stewart', 'Sullivan', 'Simmons', 'Sanders', 'Russell', 'Reed', 'Rogers', 'Richardson', 'Bennett', 'Brooks', 'Bell', 'Bailey', 'Cooper', 'Collins', 'Cook', 'Cox', 'Coleman', 'Dixon', 'Daniels', 'Duncan', 'Dean', 'Foster', 'Fisher', 'Ford', 'Graham', 'Griffin', 'Gibson', 'Murphy', 'Morgan', 'Morris', 'Murray', 'Peterson', 'Phillips', 'Powell', 'Parker', 'Watson', 'Wood', 'Ward', 'Warren',
  // Expanded A–Z surname coverage (at least 15 distinct surnames per letter A–Z)
  'Alexander', 'Alvarez', 'Arnold', 'Armstrong', 'Austin', 'Andrews', 'Aguilar', 'Atkins', 'Allison', 'Abbott', 'Alvarado', 'Avery', 'Archer',
  'Barnes', 'Bryant', 'Butler', 'Burns', 'Black', 'Boyd', 'Bradley', 'Barker', 'Bishop', 'Burton', 'Bowman',
  'Cruz', 'Chavez', 'Crawford', 'Castillo', 'Carroll', 'Chapman', 'Cunningham', 'Curtis', 'Chambers',
  'Diaz', 'Dunn', 'Day', 'Douglas', 'Dawson', 'Delgado', 'Davidson', 'Dominguez', 'Decker', 'Doyle', 'Dalton', 'Drake',
  'Evans', 'Edwards', 'Ellis', 'Elliott', 'Estrada', 'Erickson', 'Espinoza', 'English', 'Emerson', 'Eaton', 'Ewing', 'Everett', 'Elias', 'Escobar', 'Elkins',
  'Fernandez', 'Freeman', 'Ferguson', 'Fuller', 'Fox', 'Frazier', 'Fields', 'Fleming', 'Fowler', 'Franklin', 'Fletcher', 'Francis',
  'Gomez', 'Gray', 'Gordon', 'Grant', 'Guzman', 'Gardner', 'Garza', 'George', 'Gilbert', 'Garrett', 'Guerrero',
  'Ingram', 'Ibarra', 'Irwin', 'Irving', 'Ivey', 'Ireland', 'Isaac', 'Isbell', 'Inman', 'Iverson', 'Irons', 'Ives', 'Irizarry', 'Ishmael', 'Irby',
  'James', 'Jenkins', 'Jordan', 'Jimenez', 'Johnston', 'Jacobs', 'Jensen', 'Jennings', 'Joseph', 'Jefferson', 'Juarez', 'Jarvis', 'Johns',
  'Kelly', 'Kim', 'Kennedy', 'Knight', 'Kelley', 'Keller', 'Klein', 'Kramer', 'Kerr', 'Keith', 'Kemp', 'Kirk', 'Knox', 'Kaufman', 'Kent',
  'Long', 'Lawrence', 'Lawson', 'Lynch', 'Lane', 'Larson', 'Little', 'Lucas', 'Lowe', 'Lambert', 'Leonard', 'Lloyd', 'Logan',
  'Myers', 'Mendoza', 'Marshall', 'Mason', 'Matthews', 'McDonald', 'Medina', 'Meyer', 'Mills',
  'Nichols', 'Newman', 'Neal', 'Norman', 'Norris', 'Norton', 'Nunez', 'Navarro', 'Nolan', 'Newton', 'Nash', 'Noble', 'Nixon', 'Nance',
  'Ortiz', 'Olson', 'Oliver', 'Owens', 'Ortega', 'Ochoa', 'Osborne', 'Odom', 'Olsen', 'Orr', 'Orozco', 'Overton', 'Otis', 'Oakes', 'Odell',
  'Price', 'Perry', 'Patterson', 'Porter', 'Palmer', 'Payne', 'Pierce', 'Patel', 'Pearson', 'Pena', 'Page',
  'Quinn', 'Quintero', 'Quiroz', 'Quigley', 'Quick', 'Quinones', 'Quarles', 'Queen', 'Qualls', 'Quillen', 'Quesada', 'Quade', 'Quinlan', 'Quintana', 'Quisenberry',
  'Ross', 'Reyes', 'Reynolds', 'Ruiz', 'Rose', 'Romero', 'Rice', 'Robertson', 'Ryan', 'Ray',
  'Sanders', 'Stevens', 'Simpson', 'Stone', 'Shaw', 'Snyder', 'Spencer', 'Schmidt', 'Stephens', 'Stanley', 'Steele', 'Silva',
  'Turner', 'Tucker', 'Terry', 'Tran', 'Todd', 'Tate', 'Townsend', 'Thornton', 'Trujillo', 'Tanner', 'Tyler', 'Travis',
  'Underwood', 'Uribe', 'Upton', 'Urban', 'Ulloa', 'Usher', 'Ulrich', 'Umana', 'Unger', 'Urbina', 'Upchurch', 'Ussery', 'Uhl', 'Urrutia', 'Unruh',
  'Vasquez', 'Vargas', 'Vaughn', 'Vega', 'Valdez', 'Vance', 'Valencia', 'Velasquez', 'Villarreal', 'Vincent', 'Valenzuela', 'Valentine', 'Vela', 'Vera', 'Vinson',
  'Wallace', 'Woods', 'West', 'Webb', 'Wells', 'Weaver', 'Wagner', 'Washington', 'Wheeler', 'Walsh',
  'Xu', 'Xiong', 'Xavier', 'Xie', 'Xia', 'Xiao', 'Xue', 'Ximenez', 'Xanders', 'Xenos', 'Xanthos', 'Xaver', 'Xander', 'Ximenes', 'Xolo',
  'York', 'Yates', 'Yoder', 'Yu', 'Yang', 'Yanez', 'Ybarra', 'Yeager', 'Yoon', 'Yount', 'Yancey', 'Yearwood', 'Yelton', 'Yarbrough', 'Yee',
  'Zimmerman', 'Zamora', 'Zavala', 'Zhang', 'Zuniga', 'Zhou', 'Ziegler', 'Zeller', 'Zhao', 'Zink', 'Zuckerman', 'Zellers', 'Zayas', 'Zepeda', 'Zollinger'
];
const distinct = (names: string[]) => [...new Map(names.map(n => [n.toLowerCase(), n])).values()];
const proper = (v: string) => v.trim().replace(/\s+/g, ' ').replace(/(^|[\s'-])\p{L}/gu, c => c.toUpperCase());
const nicknames = new Map<string, string[]>();
const parents = new Map<string, string[]>();
const curatedParents = new Map<string, string[]>();
for (const [canonical, alias] of NICKNAME_RELATIONSHIPS) {
  nicknames.set(canonical, [...(nicknames.get(canonical) || []), alias]);
  parents.set(alias, [...(parents.get(alias) || []), canonical]);
}
for (const [canonical, family] of Object.entries(NAME_FAMILIES)) for (const alias of [...family.nicknames, ...family.spellings]) {
  const key = alias.toLowerCase();
  curatedParents.set(key, [...(curatedParents.get(key) || []), canonical]);
}
const knownGender = (name: string) => NAME_FAMILIES[name.toLowerCase()]?.gender ?? (FIRST_NAMES_MASCULINE.some(n => n.toLowerCase() === name.toLowerCase()) ? 'masculine' : FIRST_NAMES_FEMININE.some(n => n.toLowerCase() === name.toLowerCase()) ? 'feminine' : undefined);
export const NICKNAME_DATA_STATS = { relationships: NICKNAME_RELATIONSHIPS.length, names: new Set(NICKNAME_RELATIONSHIPS.flat()).size };
export function firstNameCandidates(config: NameConfiguration): string[] {
  const pool = config.gender === 'masculine' ? [...FIRST_NAMES_MASCULINE, ...FIRST_NAMES_NEUTRAL] : config.gender === 'feminine' ? [...FIRST_NAMES_FEMININE, ...FIRST_NAMES_NEUTRAL] : [...FIRST_NAMES_MASCULINE, ...FIRST_NAMES_FEMININE, ...FIRST_NAMES_NEUTRAL];
  if (config.mode === 'random') return distinct(pool);
  const first = proper(config.firstName);
  const key = first.toLowerCase();
  const family = NAME_FAMILIES[key];
  const parentNames = distinct([...(curatedParents.get(key) || []), ...(parents.get(key) || [])]);
  const parentGenders = new Set(parentNames.map(knownGender).filter(Boolean));
  const inferredGender = knownGender(first) ?? (parentGenders.size === 1 ? [...parentGenders][0] : undefined);
  const compatible = !inferredGender || config.gender === 'mixed' || inferredGender === config.gender;
  // One parent/sibling lookup is bounded and avoids merging unrelated families through ambiguous nicknames.
  const effectiveGender = config.gender === 'mixed' ? inferredGender : config.gender;
  const related = parentNames.filter(parent => {
    const pg = knownGender(parent);
    return (!effectiveGender || !pg || pg === effectiveGender) && (config.gender === 'mixed' || !pg || pg === config.gender);
  });
  const relatives = related.flatMap(parent => [proper(parent), ...(NAME_FAMILIES[parent]?.nicknames || []), ...(NAME_FAMILIES[parent]?.spellings || []), ...(nicknames.get(parent) || []).map(proper)]);
  const rawNicknames = (nicknames.get(key) || []).map(proper).filter(n => !effectiveGender || !knownGender(n) || knownGender(n) === effectiveGender);
  const preferred = compatible ? [...(family?.nicknames ?? []), ...(family?.spellings ?? []), ...relatives, ...rawNicknames, first] : [];
  const initialPool = config.gender !== 'mixed'
    ? pool
    : effectiveGender === 'masculine'
      ? [...FIRST_NAMES_MASCULINE, ...FIRST_NAMES_NEUTRAL]
      : effectiveGender === 'feminine'
        ? [...FIRST_NAMES_FEMININE, ...FIRST_NAMES_NEUTRAL]
        : pool;
  return distinct([...preferred, ...(config.sameInitial ? initialPool.filter(n => n[0]?.toLowerCase() === first[0]?.toLowerCase()) : [])]).filter(Boolean);
}
export function surnameCandidates(config: NameConfiguration): string[] {
  const pool = distinct([...LAST_NAMES, ...EXTRA_SURNAMES]);
  return config.mode === 'random' ? pool : distinct([proper(config.lastName), ...pool.filter(n => n[0]?.toLowerCase() === config.lastName.trim()[0]?.toLowerCase())]).filter(Boolean);
}
/** Name jigging strategies:
 * - 'smart': nicknames/spellings first, then gender-matched same-first-letter names (Daniel -> Dan, Danny, David, Derek...)
 * - 'family': keeps the real person's own name forms (Daniel -> Dan/Danny), falling back to same-initial only when none exist
 * - 'initial': swaps directly to a different name sharing the first initial (Dan -> David, Derek)
 * Last names always use the same-initial swap across the full A–Z surname pool. */
export type NameJigMode = 'smart' | 'family' | 'initial';
const ALL_FIRST_NAMES = distinct([...FIRST_NAMES_MASCULINE, ...FIRST_NAMES_FEMININE, ...FIRST_NAMES_NEUTRAL]);
const ALL_SURNAMES = distinct([...LAST_NAMES, ...EXTRA_SURNAMES]);
const sameInitial = (pool: string[], name: string) => {
  const initial = name.trim()[0]?.toLowerCase();
  return initial ? pool.filter(n => n[0]?.toLowerCase() === initial) : [];
};

/** Best-effort gender so initial swaps stay consistent (Dan -> David, Mary-Jane -> Michelle). */
export function inferNameGender(name: string): Exclude<NameGender, 'mixed'> | undefined {
  const direct = knownGender(name);
  if (direct) return direct;
  const key = proper(name).toLowerCase();
  const parentNames = distinct([...(curatedParents.get(key) || []), ...(parents.get(key) || [])]);
  const genders = new Set(parentNames.map(knownGender).filter(Boolean));
  if (genders.size === 1) return [...genders][0] as Exclude<NameGender, 'mixed'>;
  // For hyphenated first names (e.g. "Mary-Jane"), check the leading component so gender stays consistent.
  const firstPart = key.split(/[-\s]/)[0];
  if (firstPart && firstPart !== key) {
    return knownGender(firstPart);
  }
  return undefined;
}

const genderedFirstPool = (gender?: NameGender) =>
  gender === 'masculine' ? [...FIRST_NAMES_MASCULINE, ...FIRST_NAMES_NEUTRAL]
  : gender === 'feminine' ? [...FIRST_NAMES_FEMININE, ...FIRST_NAMES_NEUTRAL]
  : ALL_FIRST_NAMES;

/** Candidate first names for a jig, original first. */
export function firstNameVariants(name: string, mode: NameJigMode): string[] {
  const first = proper(name);
  if (!first) return [];
  const gender = inferNameGender(first);
  if (mode === 'smart') {
    const family = distinct(firstNameCandidates({ mode: 'smart', gender: 'mixed', firstName: first, lastName: '', sameInitial: false }));
    return distinct([...family, first, ...sameInitial(genderedFirstPool(gender), first)]);
  }
  if (mode === 'family') {
    const family = distinct(firstNameCandidates({ mode: 'smart', gender: 'mixed', firstName: first, lastName: '', sameInitial: false }));
    if (family.some(n => n.toLowerCase() !== first.toLowerCase())) return family;
  }
  return distinct([first, ...sameInitial(genderedFirstPool(gender), first)]);
}

/** Candidate surnames for a jig (original first), always a same-initial swap. */
export function lastNameVariants(name: string): string[] {
  const last = proper(name);
  if (!last) return [];
  return distinct([last, ...sameInitial(ALL_SURNAMES, last)]);
}

export function generateNames(config: NameConfiguration, quantity: number, random = Math.random, existingFullNames: readonly string[] = []): Array<{ firstName: string; lastName: string }> {
  if (hasNameControls(config.components)) {
    assertNameListCapacity(config.components, quantity);
    // Generate only kept components, using the existing pools and ordering.
    let first = firstNameCandidates(config), last = surnameCandidates(config);
    if (config.mode === 'random') { first = shuffle(first, random); last = shuffle(last, random); }
    if ((config.components!.firstName.mode === 'keep' && !first.length) || (config.components!.lastName.mode === 'keep' && last.length < quantity)) throw new Error('Not enough generated names for the kept component. Reduce the quantity or change its reference settings.');
    return applyNameControls(Array.from({ length: quantity }, (_, i) => ({ firstName: first[i % first.length] ?? '', lastName: last[i] ?? '' })), config.components);
  }
  let first = firstNameCandidates(config), last = surnameCandidates(config);
  if (!first.length || last.length < quantity) throw new Error(`Only ${first.length ? last.length : 0} names with distinct surnames are available. Reduce the quantity or change the reference surname or gender settings.`);
  if (config.mode === 'random') { first = shuffle(first, random); last = shuffle(last, random); }
  const used = new Set(existingFullNames.map(n => n.trim().toLowerCase().replace(/\s+/g, ' ')));
  const result: Array<{ firstName: string; lastName: string }> = [];
  for (const surname of last) {
    if (result.length === quantity) break;
    for (let offset = 0; offset < first.length; offset++) {
      const given = first[(result.length + offset) % first.length];
      const key = `${given} ${surname}`.toLowerCase();
      if (used.has(key)) continue;
      used.add(key); result.push({ firstName: given, lastName: surname }); break;
    }
  }
  if (result.length < quantity) throw new Error(`Only ${result.length} unused names with distinct surnames are available. Reduce the quantity or expand the name settings.`);
  return result;
}
