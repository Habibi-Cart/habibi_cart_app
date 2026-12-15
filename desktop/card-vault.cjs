const { isRealSafeStorageAvailable } = require('./network-safety.cjs');

function isValidCardNumber(value) {
  if (typeof value !== 'string' || !/^\d{12,19}$/.test(value)) return false;
  let sum = 0, double = false;
  for (let i = value.length - 1; i >= 0; i--) {
    let digit = Number(value[i]);
    if (double) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit; double = !double;
  }
  return sum > 0 && sum % 10 === 0;
}

function encryptCardNumber(safeStorage, number) {
  if (!isValidCardNumber(number)) throw new Error('Enter a valid full card number.');
  if (!isRealSafeStorageAvailable(safeStorage)) throw new Error('Encrypted card storage is unavailable.');
  return safeStorage.encryptString(number).toString('base64');
}

function decryptCardNumber(safeStorage, encrypted) {
  if (typeof encrypted !== 'string' || encrypted.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted)) throw new Error('The saved card number is invalid.');
  if (!isRealSafeStorageAvailable(safeStorage)) throw new Error('Encrypted card storage is unavailable.');
  const number = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  if (!isValidCardNumber(number)) throw new Error('The saved card number is invalid.');
  return number;
}

/** Compare OS-encrypted numbers without returning either number to the renderer. */
function matchCardNumbers(safeStorage, input) {
  if (!input || !Array.isArray(input.candidates) || input.candidates.length > 128) throw new Error('Invalid card comparison.');
  const read = token => {
    try { return decryptCardNumber(safeStorage, token); }
    catch { return undefined; }
  };
  const number = read(input.number);
  return input.candidates.map(token => {
    const other = number ? read(token) : undefined;
    return other === undefined ? 'unavailable' : other === number ? 'same' : 'different';
  });
}

const isValidCardCvv = value => typeof value === 'string' && /^\d{3,4}$/.test(value);

function encryptCardCvv(safeStorage, cvv) {
  if (!isValidCardCvv(cvv)) throw new Error('CVV must have 3 or 4 digits.');
  if (!isRealSafeStorageAvailable(safeStorage)) throw new Error('Encrypted card storage is unavailable.');
  return safeStorage.encryptString(cvv).toString('base64');
}

function decryptCardCvv(safeStorage, encrypted) {
  if (typeof encrypted !== 'string' || encrypted.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted)) throw new Error('The saved CVV is invalid.');
  if (!isRealSafeStorageAvailable(safeStorage)) throw new Error('Encrypted card storage is unavailable.');
  const cvv = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  if (!isValidCardCvv(cvv)) throw new Error('The saved CVV is invalid.');
  return cvv;
}
module.exports = { isValidCardNumber, encryptCardNumber, decryptCardNumber, matchCardNumbers, encryptCardCvv, decryptCardCvv };
