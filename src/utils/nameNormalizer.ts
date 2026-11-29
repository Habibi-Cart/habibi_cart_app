/**
 * Normalizes person names:
 * - Fixes awkward casing (e.g. "jOhN" -> "John")
 * - Handles hyphens (e.g. "smith-jones" -> "Smith-Jones")
 * - Handles Irish/Scottish prefixes (e.g. "o'neill" -> "O'Neill", "mcdonald" -> "McDonald")
 * - Preserves apostrophes and trims redundant whitespace
 */
export function normalizeName(name: string): string {
  if (!name) return '';
  const trimmed = name.trim().replace(/\s+/g, ' ');
  
  // Split on spaces and hyphens while preserving delimiters
  return trimmed
    .split(' ')
    .map(word => {
      // Split by hyphen if any
      return word
        .split('-')
        .map(part => {
          if (!part) return '';
          // Check for apostrophe e.g. O'Connor
          if (part.includes("'")) {
            return part
              .split("'")
              .map(sub => sub.charAt(0).toUpperCase() + sub.slice(1).toLowerCase())
              .join("'");
          }
          // Check for McDonald or MacIntyre
          const lower = part.toLowerCase();
          if (lower.startsWith('mc') && lower.length > 2) {
            return 'Mc' + lower.charAt(2).toUpperCase() + lower.slice(3);
          }
          if (lower.startsWith('mac') && lower.length > 4 && !['mace', 'mach'].includes(lower.slice(0, 4))) {
            return 'Mac' + lower.charAt(3).toUpperCase() + lower.slice(4);
          }
          return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
        })
        .join('-');
    })
    .join(' ');
}

export function normalizeEmail(email: string): string {
  if (!email) return '';
  return email.trim().toLowerCase();
}

/**
 * Standardizes US phone numbers into (XXX) XXX-XXXX format
 */
export function formatPhoneNumber(phone: string): string {
  if (!phone) return '';
  // Extract all digits
  let digits = phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return phone.trim();
}
