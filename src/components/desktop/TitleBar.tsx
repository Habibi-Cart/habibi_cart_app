import React,{useEffect,useRef} from 'react';
import {useShallow} from 'zustand/react/shallow';
import {Minus,Square,X,Search,Sun,Moon} from 'lucide-react';
import {useProfileStore} from '../../store/useProfileStore';
import {allowProfileNavigation} from '../profiles/profileUiPreferences';
export const TitleBar:React.FC=()=>{
 const {globalProfileSearch,setGlobalProfileSearch,theme,toggleTheme}=useProfileStore(useShallow(s=>({globalProfileSearch:s.globalProfileSearch,setGlobalProfileSearch:s.setGlobalProfileSearch,theme:s.theme,toggleTheme:s.toggleTheme})));
 const searchInput=useRef<HTMLInputElement>(null);
 const desktop=!!window.desktopApp&&window.desktopApp.platform!=='web',isMac=window.desktopApp?.platform==='darwin'||(!desktop&&/Mac|iPhone|iPad/i.test(navigator.userAgent)),customWindowControls=desktop&&!isMac;
 useEffect(()=>{const search=(e:KeyboardEvent)=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();searchInput.current?.focus();searchInput.current?.select();}};window.addEventListener('keydown',search);return ()=>window.removeEventListener('keydown',search);},[]);
 return <header className="hc-titlebar app-drag-region"><div className="hc-brand"><img src="/assets/dashboard-icon.png" alt="Habibi Cart"/><strong>Habibi Cart</strong></div>
 <div className="hc-global-search app-no-drag"><Search size={21}/><input ref={searchInput} aria-label="Search profiles" value={globalProfileSearch}
   onChange={e=>{if(allowProfileNavigation())setGlobalProfileSearch(e.target.value);}}
   onKeyDown={e=>{if(e.key==='Escape'&&globalProfileSearch&&allowProfileNavigation()){e.stopPropagation();setGlobalProfileSearch('');}}}
   placeholder="Search all profiles..."/><kbd>{isMac?'Command K':'Ctrl K'}</kbd></div>
 <div className="hc-window-actions app-no-drag"><button className="hc-theme-toggle" aria-label="Toggle theme" title={theme==='dark'?'Switch to Light mode':'Switch to Dark mode'} onClick={toggleTheme}>{theme==='dark'?<Moon size={22}/>:<Sun size={22}/>}</button>{customWindowControls&&<div className="hc-window-buttons"><button aria-label="Minimize" onClick={()=>window.desktopApp?.minimize()}><Minus size={18}/></button><button aria-label="Maximize or restore" onClick={()=>window.desktopApp?.toggleMaximize()}><Square size={16}/></button><button aria-label="Close" onClick={()=>window.desktopApp?.close()}><X size={21}/></button></div>}</div></header>;
};
