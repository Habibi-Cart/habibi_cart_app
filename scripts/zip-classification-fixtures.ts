import type { ClassifiedZip, ClassificationSource } from '../src/utils/addressLookup';

// TEST EVIDENCE ONLY. Not an application dataset or a licensed redistribution feed.
// Individually checked against the primary postal-data provider's classification field.
// Pages report 2026-10-01 data; checked 2026-11-02. No classifications inferred from population/ZCTA.
import evidence from './zip-classification-fixtures.json';
export const classificationEvidence = evidence as ClassifiedZip[];
export const fixtureSource: ClassificationSource = {
  label: 'Classification fixture - tests only',
  lookup: async zips => classificationEvidence.filter(record => zips.includes(record.zip))
};
