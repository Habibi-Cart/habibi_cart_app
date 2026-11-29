import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {createAddressJigConfiguration,withWizardNameControls,prepareConfiguredProfiles,completeConfiguredProfiles} from '../src/utils/profileCreation';
import {planCreationNames} from '../src/utils/creationNameSettings';
import {seededRandom} from '../src/utils/generationInputs';
import {MAX_ADDRESS_JIG_PROFILES} from '../src/utils/generationLimits';
import type {Profile} from '../src/types';
import type {AddressJigRow} from '../src/utils/addressJigBatch';
const group={id:'bench',name:'Fictional',color:'#663399',createdAt:''};
const measurements=[];
for(const quantity of [10,100,500,1000]){
 const c=withWizardNameControls(createAddressJigConfiguration(group.id,7),true);c.quantity=quantity;c.addressJigs!.perAddress=1;
 c.addressJigs!.addresses=Array.from({length:quantity},(_,i)=>({id:'source-'+i,label:'Fictional '+i,firstName:i%2?'Michael':'Daniel',lastName:i%2?'Brown':'Hatab',phone:'8455550100',address1:(100+i)+' Main Street',address2:'Apt 320',city:'Albany',state:'NY',zip:'12207',country:'US'}));
 c.names.components!.lastName={mode:'generate',generationMethod:'smart',value:'',list:''};
 const snapshot=JSON.stringify(c.addressJigs!.addresses);if(quantity>MAX_ADDRESS_JIG_PROFILES)assert.throws(()=>prepareConfiguredProfiles(c,[group],[],[],seededRandom(4)),/up to 250/);
 const profiles:Profile[]=[],rows:AddressJigRow[]=[];let prepareMs=0,completionMs=0;const batchSizes:number[]=[];
 for(let offset=0;offset<quantity;offset+=MAX_ADDRESS_JIG_PROFILES){const addresses=c.addressJigs!.addresses.slice(offset,offset+MAX_ADDRESS_JIG_PROFILES),batch={...c,quantity:addresses.length,addressJigs:{...c.addressJigs!,addresses}};const start=performance.now(),prepared=prepareConfiguredProfiles(batch,[group],[],profiles,seededRandom(4+offset)),preparedAt=performance.now(),generated=completeConfiguredProfiles(prepared,[group],[],profiles),finished=performance.now();prepareMs+=preparedAt-start;completionMs+=finished-preparedAt;profiles.push(...generated);rows.push(...prepared.addressJigPlan!.rows);batchSizes.push(addresses.length);}
 assert.equal(profiles.length,quantity);assert.equal(JSON.stringify(c.addressJigs!.addresses),snapshot);
 for(const p of profiles){const source=c.addressJigs!.addresses.find(a=>a.id===p.sourceAddressId)!;assert.equal(p.shippingFirstName,source.firstName);assert.equal(p.billingName,source.firstName+' '+source.lastName);assert.equal(p.shippingPhone,'(845) 555-0100');}
 planCreationNames(c.names,quantity,rows,seededRandom(4));const samples=[];for(let run=0;run<3;run++){const t=performance.now();const result=planCreationNames(c.names,quantity,rows,seededRandom(4));samples.push(performance.now()-t);assert.equal(result.rows.length,quantity);assert.deepEqual(result.errors,[]);assert.deepEqual(result.limitations,[]);}
 measurements.push({quantity,complete:profiles.filter(p=>p.status==='complete').length,incomplete:profiles.filter(p=>p.status==='incomplete').length,batchSizes,prepareMs,completionMs,generationMs:prepareMs+completionMs,nameResolutionSamplesMs:samples,nameResolutionMedianMs:[...samples].sort((a,b)=>a-b)[1]});
}
await writeFile('PHASE_3A2_NAME_BENCHMARKS.json',JSON.stringify({description:'Fictional Saved Library addresses, one profile each. One integrated generation sample using legal batches of at most 250 (the limit is asserted); median of three name-resolution passes after warmup. No timed I/O. Payment uses existing Assign Later behavior; no payment credentials are supplied.',measurements},null,2));
console.log(JSON.stringify(measurements));
