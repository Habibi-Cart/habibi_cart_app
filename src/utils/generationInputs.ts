import Papa from 'papaparse';
export type ShortListChoice = 'blank' | 'reuse' | 'generate';
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 2 ** 32; };
}
export function listValue(values: string[], index: number, choice: ShortListChoice, generate:()=>string): string {
  if (index < values.length) return values[index];
  if (choice==='reuse' && values.length) return values[index % values.length];
  return choice==='generate' ? generate() : '';
}
export interface PastedAddress { address1:string; address2:string; city:string; state:string; zip:string; country:string }
/** One CSV/TSV row per address. Plain street rows use explicitly supplied shared locality. */
export function parsePastedAddresses(text:string, shared:Omit<PastedAddress,'address1'|'address2'>): PastedAddress[] {
  const result=Papa.parse<string[]>(text.trim(),{skipEmptyLines:'greedy',delimiter:text.includes('\t') ? '\t' : ','});
  if (result.errors.length) throw new Error(`Address list: ${result.errors[0].message}`);
  return result.data.filter(row=>row.some(v=>v.trim())).map(row=> {
    const v=row.map(s=>s.trim());
    return v.length===1 ? {address1:v[0],address2:'',...shared} : {address1:v[0] || '',address2:v[1] || '',city:v[2] || shared.city,state:v[3] || shared.state,zip:v[4] || shared.zip,country:v[5] || shared.country};
  });
}
