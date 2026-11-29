import {useEffect,useRef,useState} from 'react';
/** One transient Profiles menu at a time, including existing context menus. */
export function useProfileMenu(){
 const [open,setOpen]=useState(false),ref=useRef<HTMLDivElement>(null);
 useEffect(()=>{const outside=(e:Event)=>{if(!(e.target instanceof Node)||!ref.current?.contains(e.target))setOpen(false);};const close=()=>setOpen(false);const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){ref.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();close();}};window.addEventListener('pointerdown',outside,true);window.addEventListener('contextmenu',close,true);window.addEventListener('habibi-profile-menu',outside);window.addEventListener('keydown',key);window.addEventListener('blur',close);window.addEventListener('resize',close);return()=>{window.removeEventListener('pointerdown',outside,true);window.removeEventListener('contextmenu',close,true);window.removeEventListener('habibi-profile-menu',outside);window.removeEventListener('keydown',key);window.removeEventListener('blur',close);window.removeEventListener('resize',close);};},[]);
 return {open,ref,close:()=>setOpen(false),toggle:()=>{const next=!open;window.dispatchEvent(new Event('habibi-profile-menu'));setOpen(next);}};
}
