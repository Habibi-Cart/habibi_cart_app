import { syntheticPhone } from '../utils/phoneNumbers';
export const FIRST_NAMES_MASCULINE = [
  'James', 'John', 'Robert', 'Michael', 'William', 'David', 'Richard', 'Joseph', 'Thomas', 'Charles',
  'Daniel', 'Matthew', 'Anthony', 'Mark', 'Donald', 'Steven', 'Andrew', 'Paul', 'Joshua', 'Kenneth',
  'Kevin', 'Brian', 'George', 'Timothy', 'Ronald', 'Edward', 'Jason', 'Jeffrey', 'Ryan', 'Jacob',
  'Gary', 'Nicholas', 'Eric', 'Jonathan', 'Stephen', 'Larry', 'Justin', 'Scott', 'Brandon', 'Benjamin',
  'Samuel', 'Gregory', 'Alexander', 'Frank', 'Patrick', 'Raymond', 'Jack', 'Dennis', 'Jerry', 'Tyler'
];

export const FIRST_NAMES_FEMININE = [
  'Mary', 'Patricia', 'Jennifer', 'Linda', 'Elizabeth', 'Barbara', 'Susan', 'Jessica', 'Sarah', 'Karen',
  'Lisa', 'Nancy', 'Betty', 'Margaret', 'Sandra', 'Ashley', 'Kimberly', 'Emily', 'Donna', 'Michelle',
  'Carol', 'Amanda', 'Dorothy', 'Melissa', 'Deborah', 'Stephanie', 'Rebecca', 'Sharon', 'Laura', 'Cynthia',
  'Kathleen', 'Amy', 'Angela', 'Shirley', 'Anna', 'Brenda', 'Pamela', 'Emma', 'Nicole', 'Helen',
  'Samantha', 'Katherine', 'Christine', 'Debra', 'Rachel', 'Carolyn', 'Janet', 'Maria', 'Heather', 'Diane'
];

export const FIRST_NAMES_NEUTRAL = [
  'Alex', 'Jordan', 'Taylor', 'Morgan', 'Casey', 'Riley', 'Avery', 'Parker', 'Quinn', 'Dakota',
  'Reese', 'Cameron', 'Skyler', 'Logan', 'Kendall', 'Rowan', 'Finley', 'Hayden', 'Sawyer', 'Emerson',
  'Peyton', 'River', 'Dallas', 'Eden', 'Sage', 'Jesse', 'Kai', 'Harley', 'Charlie', 'Alexis'
];

export const LAST_NAMES = [
  'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Rodriguez', 'Martinez',
  'Hernandez', 'Lopez', 'Gonzalez', 'Wilson', 'Anderson', 'Thomas', 'Taylor', 'Moore', 'Jackson', 'Martin',
  'Lee', 'Perez', 'Thompson', 'White', 'Harris', 'Sanchez', 'Clark', 'Ramirez', 'Lewis', 'Robinson',
  'Walker', 'Young', 'Allen', 'King', 'Wright', 'Scott', 'Torres', 'Nguyen', 'Hill', 'Flores',
  'Green', 'Adams', 'Nelson', 'Baker', 'Hall', 'Rivera', 'Campbell', 'Mitchell', 'Carter', 'Roberts'
];

export interface UsLocation {
  city: string;
  state: string;
  zip: string;
}

export const US_LOCATIONS: UsLocation[] = [
  { city: 'New York', state: 'NY', zip: '10001' },
  { city: 'Los Angeles', state: 'CA', zip: '90001' },
  { city: 'Chicago', state: 'IL', zip: '60601' },
  { city: 'Houston', state: 'TX', zip: '77001' },
  { city: 'Phoenix', state: 'AZ', zip: '85001' },
  { city: 'Philadelphia', state: 'PA', zip: '19101' },
  { city: 'San Antonio', state: 'TX', zip: '78201' },
  { city: 'San Diego', state: 'CA', zip: '92101' },
  { city: 'Dallas', state: 'TX', zip: '75201' },
  { city: 'San Jose', state: 'CA', zip: '95101' },
  { city: 'Austin', state: 'TX', zip: '78701' },
  { city: 'Jacksonville', state: 'FL', zip: '32099' },
  { city: 'Fort Worth', state: 'TX', zip: '76101' },
  { city: 'Columbus', state: 'OH', zip: '43201' },
  { city: 'Charlotte', state: 'NC', zip: '28201' },
  { city: 'Indianapolis', state: 'IN', zip: '46201' },
  { city: 'San Francisco', state: 'CA', zip: '94101' },
  { city: 'Seattle', state: 'WA', zip: '98101' },
  { city: 'Denver', state: 'CO', zip: '80201' },
  { city: 'Nashville', state: 'TN', zip: '37201' },
  { city: 'Boston', state: 'MA', zip: '02108' },
  { city: 'Portland', state: 'OR', zip: '97201' },
  { city: 'Las Vegas', state: 'NV', zip: '89101' },
  { city: 'Miami', state: 'FL', zip: '33101' },
  { city: 'Atlanta', state: 'GA', zip: '30301' }
];

export const STREET_NAMES = [
  'Maple', 'Oak', 'Washington', 'Lake', 'Hill', 'Pine', 'Cedar', 'Elm', 'View', 'Park',
  'Highland', 'Lincoln', 'Sunset', 'Jackson', 'Church', 'Main', 'Market', 'Chestnut', 'Walnut', 'Center'
];

export const STREET_TYPES = ['St', 'Ave', 'Blvd', 'Rd', 'Dr', 'Ln', 'Ct', 'Pl', 'Pkwy', 'Way'];

export function getRandomElement<T>(array: T[], random = Math.random): T {
  return array[Math.floor(random() * array.length)];
}

export function generateRandomFirstName(gender: 'masculine' | 'feminine' | 'neutral' | 'mixed' = 'mixed', random = Math.random): string {
  if (gender === 'masculine') return getRandomElement(FIRST_NAMES_MASCULINE, random);
  if (gender === 'feminine') return getRandomElement(FIRST_NAMES_FEMININE, random);
  if (gender === 'neutral') return getRandomElement(FIRST_NAMES_NEUTRAL, random);
  const all = [...FIRST_NAMES_MASCULINE, ...FIRST_NAMES_FEMININE, ...FIRST_NAMES_NEUTRAL];
  return getRandomElement(all, random);
}

export function generateRandomLastName(random = Math.random): string {
  return getRandomElement(LAST_NAMES, random);
}

export function generateRandomEmail(firstName?: string, lastName?: string, random = Math.random): string {
  const f = (firstName || generateRandomFirstName('mixed', random)).toLowerCase().replace(/[^a-z]/g, '');
  const l = (lastName || generateRandomLastName(random)).toLowerCase().replace(/[^a-z]/g, '');
  return `${f}.${l}.${Math.floor(random() * 1e9)}@example.invalid`;
}

export function generateRandomPhone(random = Math.random): string {
  return syntheticPhone(Math.floor(random() * 100));
}

export function generateRandomAddress(random = Math.random): {
  address1: string;
  address2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
} {
  const loc = getRandomElement(US_LOCATIONS, random);
  const streetNum = Math.floor(100 + random() * 8900);
  const streetName = getRandomElement(STREET_NAMES, random);
  const streetType = getRandomElement(STREET_TYPES, random);

  return {
    address1: `${streetNum} ${streetName} ${streetType}`,
    address2: random() > 0.65 ? `Apt ${Math.floor(1 + random() * 40)}` : '',
    city: loc.city,
    state: loc.state,
    zip: loc.zip,
    country: 'US'
  };
}
