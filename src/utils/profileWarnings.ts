import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex,utf8ToBytes} from '@noble/hashes/utils.js';
import type {Profile,ValidationIssue} from '../types';
/** Only relevant display inputs enter the digest; no credentials or plaintext contact copy is stored. */
export function warningFingerprint(p:Profile,issue:ValidationIssue):string {
 const fields=issue.field==='verification'?['unverifiedFields','email','shippingPhone','shippingAddress1','shippingAddress2','shippingCity','shippingState','shippingZip']:
 issue.field==='repeated'?['shippingName','shippingFirstName','shippingLastName','email','groupId']:
 issue.field==='cardId'?['cardId','cardNumberLast4']:
 issue.field==='expirationYear'?['expirationMonth','expirationYear','cardId']: [issue.field];
 return bytesToHex(sha256(utf8ToBytes(JSON.stringify([issue.message,...fields.map(k=>p[k as keyof Profile])]))));
}
export const warningIgnored=(p:Profile,i:ValidationIssue)=>i.severity==='warning'&&!!p.ignoredWarnings?.includes(i.message)&&(!p.ignoredWarningContext?.[i.message]||p.ignoredWarningContext[i.message]===warningFingerprint(p,i));
export function ignoredWarningChanges(p:Profile,issues:readonly ValidationIssue[],restore=false):Partial<Profile>{
 if(restore)return {ignoredWarnings:[],ignoredWarningContext:{}};
 const optional=issues.filter(i=>i.severity==='warning');
 return {ignoredWarnings:[...new Set([...(p.ignoredWarnings??[]),...optional.map(i=>i.message)])],ignoredWarningContext:{...p.ignoredWarningContext,...Object.fromEntries(optional.map(i=>[i.message,warningFingerprint(p,i)]))}};
}
