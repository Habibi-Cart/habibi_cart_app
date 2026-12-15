import { syntheticPhone } from '../utils/phoneNumbers';
export const FIRST_NAMES_MASCULINE = [
  'James', 'John', 'Robert', 'Michael', 'William', 'David', 'Richard', 'Joseph', 'Thomas', 'Charles',
  'Daniel', 'Matthew', 'Anthony', 'Mark', 'Donald', 'Steven', 'Andrew', 'Paul', 'Joshua', 'Kenneth',
  'Kevin', 'Brian', 'George', 'Timothy', 'Ronald', 'Edward', 'Jason', 'Jeffrey', 'Ryan', 'Jacob',
  'Gary', 'Nicholas', 'Eric', 'Jonathan', 'Stephen', 'Larry', 'Justin', 'Scott', 'Brandon', 'Benjamin',
  'Samuel', 'Gregory', 'Alexander', 'Frank', 'Patrick', 'Raymond', 'Jack', 'Dennis', 'Jerry', 'Tyler',
  // Expanded A–Z coverage (at least 10 masculine first names per letter)
  'Aaron', 'Adam', 'Adrian', 'Alan', 'Albert', 'Austin', 'Arthur', 'Antonio', 'Ali',
  'Bradley', 'Bruce', 'Bryan', 'Brett', 'Blake', 'Bryce', 'Barry', 'Bennett',
  'Christopher', 'Carlos', 'Christian', 'Caleb', 'Carl', 'Craig', 'Curtis', 'Connor', 'Colin', 'Cole',
  'Derek', 'Dylan', 'Dominic', 'Damian', 'Dean', 'Drew', 'Dalton', 'Dustin', 'Darren', 'Declan', 'Dave', 'Drake',
  'Ethan', 'Evan', 'Elijah', 'Eli', 'Edwin', 'Edgar', 'Emmanuel', 'Elliott', 'Enrique',
  'Felix', 'Fernando', 'Francis', 'Frederick', 'Franklin', 'Fabian', 'Floyd', 'Forrest', 'Francisco', 'Finn',
  'Gabriel', 'Gavin', 'Grant', 'Garrett', 'Glenn', 'Gordon', 'Graham', 'Gustavo',
  'Henry', 'Hunter', 'Harrison', 'Hector', 'Harold', 'Howard', 'Harvey', 'Hugh', 'Hugo', 'Heath',
  'Ian', 'Isaac', 'Isaiah', 'Ivan', 'Idris', 'Ira', 'Irving', 'Ignacio', 'Israel', 'Ibrahim',
  'Kenneth', 'Kyle', 'Keith', 'Kurt', 'Karl', 'Kaleb', 'Keaton', 'Kendrick', 'Kieran', 'Johnathon',
  'Lucas', 'Liam', 'Luke', 'Lawrence', 'Leo', 'Leon', 'Leonardo', 'Louis', 'Lance', 'Landon', 'Levi',
  'Marcus', 'Mason', 'Martin', 'Mitchell', 'Miles', 'Maxwell', 'Malcolm', 'Manuel', 'Miguel',
  'Nathan', 'Nathaniel', 'Noah', 'Neil', 'Nelson', 'Nolan', 'Norman', 'Nash', 'Nigel', 'Noel',
  'Oliver', 'Owen', 'Oscar', 'Omar', 'Otis', 'Orlando', 'Orion', 'Otto', 'Oswald', 'Orson',
  'Peter', 'Philip', 'Preston', 'Pierce', 'Pedro', 'Phillip', 'Pablo', 'Porter', 'Palmer',
  'Quentin', 'Quincy', 'Quinton', 'Quinlan', 'Quade', 'Quest', 'Quillan', 'Quigley', 'Quirino', 'Quinten',
  'Roger', 'Russell', 'Randy', 'Ralph', 'Rafael', 'Ruben', 'Roman', 'Ross',
  'Sean', 'Sebastian', 'Shane', 'Seth', 'Simon', 'Spencer', 'Stanley', 'Shawn', 'Sohil', 'Sal', 'Santi', 'Sanji',
  'Trevor', 'Travis', 'Troy', 'Theodore', 'Tristan', 'Todd', 'Tony', 'Terrence', 'Tanner',
  'Ulysses', 'Uriah', 'Umar', 'Ulises', 'Uri', 'Upton', 'Urban', 'Uriel', 'Usman', 'Ulrich',
  'Victor', 'Vincent', 'Vance', 'Vernon', 'Vaughn', 'Valentino', 'Virgil', 'Vinnie', 'Vito', 'Vicente',
  'Wyatt', 'Wesley', 'Walter', 'Warren', 'Wade', 'Wayne', 'Weston', 'Winston', 'Walker', 'Willis',
  'Xavier', 'Xander', 'Xavion', 'Xavian', 'Xeno', 'Xylon', 'Ximeno', 'Xanthus', 'Xzavier', 'Xerxes',
  'Yusuf', 'Yosef', 'Youssef', 'Yannick', 'Yves', 'Yohan', 'Yair', 'Yandel', 'Yehuda', 'Yuri',
  'Zachary', 'Zane', 'Zion', 'Zander', 'Zeke', 'Zavier', 'Zayden', 'Zayd', 'Zephaniah', 'Zoren'
];

export const FIRST_NAMES_FEMININE = [
  'Mary', 'Patricia', 'Jennifer', 'Linda', 'Elizabeth', 'Barbara', 'Susan', 'Jessica', 'Sarah', 'Karen',
  'Lisa', 'Nancy', 'Betty', 'Margaret', 'Sandra', 'Ashley', 'Kimberly', 'Emily', 'Donna', 'Michelle',
  'Carol', 'Amanda', 'Dorothy', 'Melissa', 'Deborah', 'Stephanie', 'Rebecca', 'Sharon', 'Laura', 'Cynthia',
  'Kathleen', 'Amy', 'Angela', 'Shirley', 'Anna', 'Brenda', 'Pamela', 'Emma', 'Nicole', 'Helen',
  'Samantha', 'Katherine', 'Christine', 'Debra', 'Rachel', 'Carolyn', 'Janet', 'Maria', 'Heather', 'Diane',
  // Expanded A–Z coverage (at least 10 feminine first names per letter)
  'Abigail', 'Alice', 'Andrea', 'Audrey', 'Amber', 'Allison', 'Alison', 'Allisandra', 'Allie', 'Ally', 'Alazama', 'Alexis', 'Ariana',
  'Bethany', 'Beverly', 'Bianca', 'Bonnie', 'Brianna', 'Brittany', 'Brooke', 'Bridget',
  'Catherine', 'Charlotte', 'Chloe', 'Claire', 'Christina', 'Courtney', 'Crystal', 'Carmen',
  'Danielle', 'Denise', 'Diana', 'Dawn', 'Destiny', 'Daisy', 'Delilah', 'Daphne',
  'Eleanor', 'Elena', 'Elaine', 'Erica', 'Erin', 'Evelyn', 'Eva', 'Esther', 'Eileen',
  'Faith', 'Fiona', 'Felicia', 'Frances', 'Francesca', 'Faye', 'Farah', 'Flora', 'Freya', 'Fern',
  'Grace', 'Gabriella', 'Gabrielle', 'Gina', 'Gloria', 'Gwendolyn', 'Georgia', 'Giselle', 'Gillian', 'Greta',
  'Hannah', 'Hailey', 'Holly', 'Heidi', 'Hope', 'Haley', 'Hazel', 'Hillary', 'Helena',
  'Isabella', 'Isabel', 'Irene', 'Iris', 'Ivy', 'Ingrid', 'Ilene', 'Imani', 'Isla', 'Irma',
  'Julia', 'Julie', 'Jacqueline', 'Jasmine', 'Joanne', 'Joyce', 'Judith', 'Jillian', 'Jocelyn',
  'Kayla', 'Kelly', 'Kendra', 'Kirsten', 'Kristen', 'Kristin', 'Katrina', 'Kylie',
  'Lauren', 'Leah', 'Leslie', 'Lillian', 'Lori', 'Lucia', 'Lydia', 'Lindsay', 'Lucy',
  'Madison', 'Megan', 'Melanie', 'Monica', 'Molly', 'Miranda', 'Madeline', 'Maya',
  'Natalie', 'Naomi', 'Nadia', 'Natasha', 'Nina', 'Nora', 'Nadine', 'Nola', 'Noelle', 'Nawal',
  'Olivia', 'Ophelia', 'Olga', 'Octavia', 'Opal', 'Oriana', 'Odette', 'Orla', 'Olympia', 'Odetta',
  'Paige', 'Paula', 'Pauline', 'Penelope', 'Phoebe', 'Priscilla', 'Pearl', 'Penny', 'Pilar',
  'Queenie', 'Quiana', 'Quinta', 'Quinley', 'Quorra', 'Quella', 'Quenby', 'Quirina', 'Quiteria', 'Quinby',
  'Renee', 'Regina', 'Rita', 'Robin', 'Rosa', 'Rose', 'Ruby', 'Ruth', 'Rory',
  'Sophia', 'Savannah', 'Shannon', 'Shelby', 'Sierra', 'Stacy', 'Stella', 'Summer', 'Sydney',
  'Tamara', 'Tanya', 'Tara', 'Teresa', 'Tessa', 'Theresa', 'Tiffany', 'Tina', 'Tracy', 'Trinity',
  'Uma', 'Ursula', 'Ulla', 'Ulani', 'Undine', 'Unity', 'Uriel', 'Ursa', 'Urvashi', 'Uta',
  'Valerie', 'Vanessa', 'Veronica', 'Victoria', 'Violet', 'Virginia', 'Vivian', 'Vera', 'Vicki', 'Veda',
  'Wendy', 'Whitney', 'Wanda', 'Willow', 'Winona', 'Winnie', 'Willa', 'Waverly', 'Wilma', 'Wren',
  'Ximena', 'Xiomara', 'Xena', 'Xanthe', 'Xenia', 'Xochitl', 'Xyla', 'Xandra', 'Xavia', 'Xylia',
  'Yasmin', 'Yolanda', 'Yvette', 'Yvonne', 'Yara', 'Yael', 'Yesenia', 'Yasmine', 'Yoko', 'Yulia',
  'Zoe', 'Zoey', 'Zara', 'Zelda', 'Zora', 'Zaria', 'Zinnia', 'Zuri', 'Zofia', 'Zaina'
];

export const FIRST_NAMES_NEUTRAL = [
  'Alex', 'Jordan', 'Taylor', 'Morgan', 'Casey', 'Riley', 'Avery', 'Parker', 'Quinn', 'Dakota',
  'Reese', 'Cameron', 'Skyler', 'Logan', 'Kendall', 'Rowan', 'Finley', 'Hayden', 'Sawyer', 'Emerson',
  'Peyton', 'River', 'Dallas', 'Eden', 'Sage', 'Jesse', 'Kai', 'Harley', 'Charlie', 'Alexis',
  'Blair', 'Devon', 'Ellis', 'Frankie', 'Gray', 'Indigo', 'Jules', 'Kerry', 'Lane', 'Marlow',
  'Noel', 'Oakley', 'Phoenix', 'Remy', 'Shiloh', 'Tatum', 'Val', 'Wren', 'Yael', 'Zion'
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
