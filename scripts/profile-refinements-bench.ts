import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {benchmarkProfiles,benchmarkCard} from './performance-fixture.mjs';
import {validateProfile} from '../src/utils/validator';
import {ignoredWarningChanges} from '../src/utils/profileWarnings';
import type {Profile,CardReference} from '../src/types';
const cards:CardReference[]=[{...benchmarkCard,brand:'Visa'}];
const measurements=[];
for(const quantity of [100,500,1000]){
 const baseline=benchmarkProfiles(quantity) as Profile[];
 const provenance=baseline.map(p=>({...p,unverifiedFields:['phone','address'] as Array<'phone'|'address'>}));
 const dismissed=provenance.map(p=>({...p,...ignoredWarningChanges(p,validateProfile(p).information??[])}));
 for(const [name,profiles]of [['ordinary',baseline],['generation-information',provenance],['dismissed-information',dismissed]]as const){
  for(const p of profiles.slice(0,10))validateProfile(p,profiles,cards);
  const samples=[];let valid=0;
  for(let run=0;run<3;run++){valid=0;const start=performance.now();for(const p of profiles)if(validateProfile(p,profiles,cards).status==='valid')valid++;samples.push(performance.now()-start);assert.equal(valid,quantity);}
  measurements.push({quantity,case:name,samplesMs:samples,medianMs:[...samples].sort((a,b)=>a-b)[1],valid});
 }
}
await writeFile('PHASE_3A1_VALIDATION_BENCHMARKS.json',JSON.stringify({node:process.version,platform:process.platform,measurement:'Three measured in-process passes after ten-record warmup. Fictional records; no I/O in timed regions.',measurements},null,2));
console.log(JSON.stringify(measurements.map(({quantity,case:name,medianMs,valid})=>({quantity,case:name,medianMs,valid})),null,2));
