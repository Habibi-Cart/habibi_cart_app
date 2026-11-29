export const MAX_GENERATION_QUANTITY = 50;

export function assertGenerationQuantity(quantity: number, allowEmpty = false): void {
  if (!Number.isInteger(quantity) || quantity < (allowEmpty ? 0 : 1) || quantity > MAX_GENERATION_QUANTITY) {
    throw new Error(`Profile count must be a whole number from ${allowEmpty ? 0 : 1} to 50.`);
  }
}

/** Jigging several saved addresses at once (for example 30 addresses × 5 jigs) may go past the usual batch size. */
export const MAX_ADDRESS_JIG_PROFILES = 250;
