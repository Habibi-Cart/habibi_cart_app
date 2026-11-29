import {useEffect,useState} from 'react';
import {useProfileStore} from '../../store/useProfileStore';
import {validateProfile} from '../../utils/validator';
import {ValidationStatus} from './ValidationStatus';
export function ProfileWarningReview(){
 const [request,setRequest]=useState<{id:string;key:number}>(),profiles=useProfileStore(s=>s.profiles),cards=useProfileStore(s=>s.cards);
 useEffect(()=>{const show=(e:Event)=>setRequest({id:(e as CustomEvent<string>).detail,key:Date.now()});window.addEventListener('habibi-profile-issues',show);return()=>window.removeEventListener('habibi-profile-issues',show);},[]);
 const p=profiles.find(p=>p.id===request?.id);
 return p?<ValidationStatus key={request!.key} validation={validateProfile(p,profiles,cards)} name={p.profileName} profileId={p.id} initiallyOpen hideBadge/>:null;
}
