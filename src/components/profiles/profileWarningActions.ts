import {useProfileStore} from '../../store/useProfileStore';
import {billingNameCorrection} from '../../utils/profileQuickEdits';
export function fixProfileBillingName(id:string){
 const state=useProfileStore.getState(),p=state.profiles.find(p=>p.id===id);if(!p)return;
 const proposal=billingNameCorrection(p,state.cards);
 if(!proposal.changes){state.showToast(proposal.reason||'No billing-name correction is needed.');return;}
 if(!window.confirm(`Set this profile's billing name to the linked cardholder "${proposal.name}"? Shipping, phones, addresses and card data will stay unchanged. The profile will keep its current Complete/Incomplete status.`))return;
 const current=useProfileStore.getState(),live=current.profiles.find(v=>v.id===id),fresh=live&&billingNameCorrection(live,current.cards);
 if(!live||JSON.stringify(live)!==JSON.stringify(p)||!fresh?.changes||fresh.name!==proposal.name){current.showToast('The profile or linked card changed. Review the warning again.');return;}
 const failure=current.updateProfile(id,fresh.changes);
 current.showToast(failure?`${failure} Review the profile; Save as Incomplete remains available.`:'Saved');
}
export const reviewProfileWarnings=(id:string)=>window.dispatchEvent(new CustomEvent('habibi-profile-issues',{detail:id}));
