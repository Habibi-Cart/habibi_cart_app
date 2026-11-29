import { create } from 'zustand';
import { PROFILE_SEARCH_FIELDS, type ProfileSearchField } from '../../utils/profileSearch';

export const PROFILE_UI_KEY = 'habibi-cart-profiles-ui-v1';
export const PROFILE_COLUMNS = [
  {id:'profileName',label:'Name',width:120,required:true},
  {id:'email',label:'Email',width:160},{id:'shippingPhone',label:'Phone',width:130},
  {id:'group',label:'Group',width:116},{id:'status',label:'Status',width:116},
  {id:'retailer',label:'Retailer',width:130,unavailable:true},
  {id:'shippingName',label:'Shipping Name',width:136},{id:'billingName',label:'Billing Name',width:136},
  {id:'shippingFirstName',label:'First Name',width:130},{id:'shippingLastName',label:'Last Name',width:130},
  {id:'shippingAddress',label:'Shipping Address',width:240},{id:'billingAddress',label:'Billing Address',width:240},
  {id:'notes',label:'Notes',width:180},
  {id:'createdAt',label:'Created Date',width:160},{id:'updatedAt',label:'Updated Date',width:160},
  {id:'shippingCity',label:'City',width:140},{id:'shippingState',label:'State',width:90},{id:'shippingZip',label:'ZIP',width:120},
  {id:'billingPhone',label:'Billing Phone',width:144},{id:'cardNickname',label:'Card Reference',width:160},
] as const;
export type ColumnId = typeof PROFILE_COLUMNS[number]['id'];
export interface ProfileLayout { order:ColumnId[]; visible:ColumnId[]; widths:Partial<Record<ColumnId,number>>; density:'compact'|'comfortable' }
export const defaultProfileLayout=():ProfileLayout=>({order:PROFILE_COLUMNS.map(c=>c.id),visible:['profileName','email','shippingPhone','group','status','shippingName','billingName'],widths:{},density:'compact'});
export function normalizeProfileLayout(value:unknown):ProfileLayout {
 const defaults=defaultProfileLayout();if(!value||typeof value!=='object')return defaults;
 const p=value as Partial<ProfileLayout>,allowed=new Set<string>(PROFILE_COLUMNS.map(c=>c.id)),supported=new Set<string>(PROFILE_COLUMNS.filter(c=>!('unavailable'in c)).map(c=>c.id));
 const order=Array.isArray(p.order)?[...new Set(p.order.filter(x=>allowed.has(x)))]:[];
 const visible=Array.isArray(p.visible)?p.visible.filter(x=>supported.has(x)):defaults.visible;
 const widths=Object.fromEntries(Object.entries(p.widths||{}).filter(([id,v])=>allowed.has(id)&&typeof v==='number'&&Number.isFinite(v)).map(([id,v])=>[id,Math.max(88,Math.min(420,Number(v)))]));
 return {order:[...order,...defaults.order.filter(x=>!order.includes(x))],visible:[...new Set<ColumnId>(['profileName',...visible])],widths,density:p.density==='comfortable'?'comfortable':'compact'};
}
type Preferences={allProfilesOpen:boolean;scope:'all'|'active'|'incomplete';layout:ProfileLayout;searchField:ProfileSearchField};
const defaults:Preferences={allProfilesOpen:false,scope:'active',layout:defaultProfileLayout(),searchField:'all'};
let navigationGuard:(()=>boolean)|undefined;
export const allowProfileNavigation=()=>navigationGuard?.()??true;
export function registerProfileNavigationGuard(guard:()=>boolean){navigationGuard=guard;return ()=>{if(navigationGuard===guard)navigationGuard=undefined;};}
function read():Preferences{try{const p=JSON.parse(localStorage.getItem(PROFILE_UI_KEY)||'null');return p?{allProfilesOpen:p.allProfilesOpen===true,scope:['all','active','incomplete'].includes(p.scope)?p.scope:'active',layout:normalizeProfileLayout(p.layout),searchField:PROFILE_SEARCH_FIELDS.some(field=>field.value===p.searchField)?p.searchField:'all'}:defaults;}catch{return defaults;}}
export const useProfileUi=create<Preferences & {error:string;save:(changes:Partial<Preferences>)=>boolean;clearError:()=>void}>((set,get)=>({...read(),error:'',clearError:()=>set({error:''}),save:changes=>{
 const next={allProfilesOpen:get().allProfilesOpen,scope:get().scope,layout:get().layout,searchField:get().searchField,...changes};
 try{localStorage.setItem(PROFILE_UI_KEY,JSON.stringify(next));set({...next,error:''});return true;}catch{set({error:'View preferences could not be saved. Your profile library was not changed.'});return false;}
}}));
