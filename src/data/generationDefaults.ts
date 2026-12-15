import type { AddressJigOptions, DuplicateField, FallbackMode } from '../types';
import type { ShortListChoice } from '../utils/generationInputs';

export type GenerationFieldMode = 'random' | 'paste' | 'same' | 'saved_list' | 'blank' | 'jig';
export interface GenerationPreferences {
  fallbackMode: FallbackMode;
  maxSmartVariations: number;
  uniqueFields: DuplicateField[];
  lockOverrides: Partial<Record<DuplicateField, boolean>>;
  firstNameMode: GenerationFieldMode;
  lastNameMode: GenerationFieldMode;
  /** Name-jig style: 'smart' tries nicknames first then same-initial names;
   * 'family' keeps only real first-name forms (Daniel->Dan);
   * 'initial' swaps directly to a different same-initial name (Dan->David).
   * The last name always swaps to a same-initial surname. */
  nameJigStyle: 'smart' | 'family' | 'initial';
  firstNameGender: 'mixed' | 'masculine' | 'feminine' | 'neutral';
  firstNamePasteVal: string;
  lastNamePasteVal: string;
  baseJigFirstName: string;
  baseJigLastName: string;
  emailMode: GenerationFieldMode;
  emailPasteVal: string;
  baseJigEmail: string;
  emailMismatchResolution: 'truncate' | 'blank' | 'reuse';
  phoneMode: GenerationFieldMode;
  phoneSameVal: string;
  phonePasteVal: string;
  shippingMode: GenerationFieldMode;
  shippingPasteVal: string;
  shippingJigBaseAddress1: string;
  shippingJigBaseAddress2: string;
  shippingJigCity: string;
  shippingJigState: string;
  shippingJigZip: string;
  shippingJigOptions: AddressJigOptions;
  shippingCountry: string;
  listShortage: ShortListChoice;
  pasteCity: string;
  pasteState: string;
  pasteZip: string;
}

/** Defaults fill unset preferences; explicit choices, including empty lists, win. */
export function createGenerationPreferences(saved: Partial<GenerationPreferences> = {}): GenerationPreferences {
  return {
    fallbackMode: 'disabled',
    maxSmartVariations: 250,
    uniqueFields: ['address'],
    lockOverrides: {},
    firstNameMode: 'same',
    lastNameMode: 'same',
    nameJigStyle: 'smart',
    firstNameGender: 'mixed',
    firstNamePasteVal: '',
    lastNamePasteVal: '',
    baseJigFirstName: '',
    baseJigLastName: '',
    emailMode: 'same',
    emailPasteVal: '',
    baseJigEmail: '',
    emailMismatchResolution: 'blank',
    phoneMode: 'same',
    phoneSameVal: '',
    phonePasteVal: '',
    shippingMode: 'jig',
    shippingPasteVal: '',
    shippingJigBaseAddress1: '',
    shippingJigBaseAddress2: '',
    shippingJigCity: '',
    shippingJigState: '',
    shippingJigZip: '',
    shippingJigOptions: { addressType: 'house', allowSyntheticDescriptors: false },
    shippingCountry: 'US',
    listShortage: 'blank',
    pasteCity: '',
    pasteState: '',
    pasteZip: '',
    ...saved
  };
}
