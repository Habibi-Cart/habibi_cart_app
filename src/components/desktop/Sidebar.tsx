import {guardProfileActions} from '../profiles/profileUiActions';
import React,{useMemo,useRef,useState} from 'react';
import {useShallow} from 'zustand/react/shallow';
import {Home,ShoppingCart,ChartNoAxesCombined,Users,Plus,WandSparkles,FolderOpen,CreditCard,Bookmark,ArrowLeftRight,FileSpreadsheet,Settings,ScanSearch,Mail,ChevronDown,Network} from 'lucide-react';
import {UpdateButton} from './UpdateButton';
import {useProfileStore} from '../../store/useProfileStore';
import {useContextMenu} from '../common/ContextMenu';
import {groupMenuItems} from '../groups/groupActions';
import {allowProfileNavigation} from '../profiles/profileUiPreferences';
export const Sidebar:React.FC=()=>{
 const {activeTab,setActiveTab,profiles,groups,cards,filterGroupId,setFilterGroupId,setIncompleteView,openGroupEditor,moveGroup}=useProfileStore(useShallow(s=>({activeTab:s.activeTab,setActiveTab:s.setActiveTab,profiles:s.profiles,groups:s.groups,cards:s.cards,filterGroupId:s.filterGroupId,setFilterGroupId:s.setFilterGroupId,setIncompleteView:s.setIncompleteView,openGroupEditor:s.openGroupEditor,moveGroup:s.moveGroup})));
 const [expanded,setExpanded]=useState(true),context=useContextMenu();
 const draggedGroup=useRef<string|null>(null);
 const [dragging,setDragging]=useState<string|null>(null);
 const [dropTarget,setDropTarget]=useState<{id:string;position:'before'|'after'}|null>(null);
 const endDrag=()=>{draggedGroup.current=null;setDragging(null);setDropTarget(null);};
 const dropPosition=(event:React.DragEvent<HTMLButtonElement>)=>event.clientY<event.currentTarget.getBoundingClientRect().top+event.currentTarget.offsetHeight/2?'before' as const:'after' as const;
 const counts=useMemo(()=>{const map=new Map<string,number>();for(const p of profiles)map.set(p.groupId,(map.get(p.groupId)||0)+1);return map;},[profiles]);
 const go=(tab:typeof activeTab)=>{if(allowProfileNavigation())setActiveTab(tab);};
 const item=(label:string,tab:typeof activeTab,Icon?:typeof Users,badge?:number)=><button key={tab} className={'hc-nav-item '+((activeTab===tab||tab==='email-accounts'&&activeTab==='email-connected')?'is-current':'')} aria-current={activeTab===tab||tab==='email-accounts'&&activeTab==='email-connected'?'page':undefined} onClick={()=>go(tab)}>{Icon&&<Icon size={21}/>}<span>{label}</span>{badge!==undefined&&<small>{badge}</small>}</button>;
 return <aside className="hc-sidebar"><div className="hc-sidebar-scroll"><nav aria-label="Dashboard" className="hc-nav-section"><span className="hc-nav-caption">DASHBOARD</span>{item('Dashboard','dashboard',Home)}{item('Orders','orders',ShoppingCart)}{item('Finance','finance',ChartNoAxesCombined)}{item('Checkout Analyzer','checkout-analyzer',ScanSearch)}</nav>
 <nav aria-label="Emails" className="hc-nav-section">
  {item('Emails','email-accounts',Mail)}
  {item('Creator','email-account-manager',WandSparkles)}
  {item('Card Vault','vault',CreditCard,cards.length)}
  {item('Saved Library','library',Bookmark)}
 </nav>
 <nav aria-label="Workspace" className="hc-nav-section hc-profile-nav"><div className="hc-nav-caption"><span>PROFILES</span><small className="hc-profile-count" aria-label={profiles.length+' total profiles'}>{profiles.length}</small><button className="hc-icon" aria-label={'Groups '+groups.length} title="Manage Groups" onClick={()=>go('groups')}><FolderOpen size={15}/></button><button className="hc-icon" title={expanded?'Collapse groups':'Expand groups'} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}><ChevronDown size={14}/></button></div>
 {expanded&&groups.length>0&&<div className="hc-nav-groups" onDragOver={event=>{
   if(!draggedGroup.current)return;
   event.preventDefault();
   const list=event.currentTarget,box=list.getBoundingClientRect();
   if(event.clientY<box.top+28)list.scrollTop-=12;
   else if(event.clientY>box.bottom-28)list.scrollTop+=12;
 }} onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setDropTarget(null);}}>
 {groups.map((g,index)=><button key={g.id} draggable={groups.length>1} data-group-id={g.id}
   title="Drag to reorder · Alt + ↑ / ↓ to move"
   aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
   className={'hc-nav-item hc-nav-group '+(activeTab==='profiles'&&filterGroupId===g.id?'is-current ':'')+(dragging===g.id?'is-dragging ':'')+(dropTarget?.id===g.id?'drop-'+dropTarget.position:'')}
   onDragStart={event=>{
     if(!allowProfileNavigation()){event.preventDefault();return;}
     context.close();draggedGroup.current=g.id;setDragging(g.id);
     event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('application/x-habibi-profile-group',g.id);
   }}
   onDragOver={event=>{if(draggedGroup.current&&draggedGroup.current!==g.id){event.preventDefault();event.dataTransfer.dropEffect='move';setDropTarget({id:g.id,position:dropPosition(event)});}}}
   onDrop={event=>{event.preventDefault();const id=draggedGroup.current;if(id&&id!==g.id)moveGroup(id,g.id,dropPosition(event));endDrag();}}
   onDragEnd={endDrag}
   onKeyDown={event=>{if(!event.altKey||!['ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const up=event.key==='ArrowUp',target=groups[index+(up?-1:1)];if(target&&allowProfileNavigation())moveGroup(g.id,target.id,up?'before':'after');}}
   onClick={()=>{if(!draggedGroup.current&&allowProfileNavigation()){setActiveTab('profiles');setIncompleteView(false);setFilterGroupId(g.id);}}}
   onContextMenu={e=>context.open(e,guardProfileActions(groupMenuItems(g)))}><i style={{background:g.color}}/><span>{g.name}</span><small>{counts.get(g.id)||0}</small></button>)}
 </div>}
 <button className="hc-nav-item" onClick={()=>{if(allowProfileNavigation())openGroupEditor();}}><Plus size={21}/><span>Add Group</span></button></nav>
 <nav aria-label="Tools" className="hc-nav-section"><span className="hc-nav-caption">TOOLBOX</span>{item('Import & Export','import-export',ArrowLeftRight)}{item('Bot Templates','templates',FileSpreadsheet)}{item('Proxies','proxies',Network)}</nav>
 <nav aria-label="Settings" className="hc-sidebar-settings">{item('Settings & Backup','settings',Settings)}</nav>
 </div><footer className="hc-sidebar-footer"><UpdateButton/></footer>{context.menu}</aside>;
};
