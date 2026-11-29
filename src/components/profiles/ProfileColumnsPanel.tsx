import {allowProfileNavigation} from './profileUiPreferences';
import {useState} from 'react';
import {ArrowDown,ArrowUp,Search,X} from 'lucide-react';
import {defaultProfileLayout,normalizeProfileLayout,PROFILE_COLUMNS,useProfileUi,type ColumnId} from './profileUiPreferences';
export function ProfileColumnsPanel({close}:{close:()=>void}){
 const layout=useProfileUi(s=>s.layout),save=useProfileUi(s=>s.save);const [draft,setDraft]=useState(()=>structuredClone(layout)),[query,setQuery]=useState('');
 const move=(id:ColumnId,delta:number)=>setDraft(p=>{const order=[...p.order],i=order.indexOf(id),j=i+delta;if(j<0||j>=order.length)return p;[order[i],order[j]]=[order[j],order[i]];return {...p,order};});
 return <aside className="hc-columns hc-panel" role="dialog" aria-label="Customize Columns" onKeyDown={e=>{if(e.key==='Escape')close();}}><header><h2>Customize Columns</h2><button className="hc-icon" aria-label="Close column customization" onClick={close}><X size={19}/></button></header>
 <label className="hc-search"><Search size={18}/><input aria-label="Search columns" placeholder="Search columns..." value={query} onChange={e=>setQuery(e.target.value)}/></label>
 <div className="hc-column-list">{draft.order.map(id=>PROFILE_COLUMNS.find(c=>c.id===id)!).filter(c=>c.label.toLowerCase().includes(query.toLowerCase())).map(c=><div className="hc-column-option" key={c.id}>
 <label title={'unavailable'in c?'Not stored on profiles in this workspace':undefined}><input type="checkbox" aria-label={`Show ${c.label} column`} disabled={'required'in c||'unavailable'in c} checked={draft.visible.includes(c.id)} onChange={e=>setDraft(p=>({...p,visible:e.target.checked?[...p.visible,c.id]:p.visible.filter(x=>x!==c.id)}))}/><span>{c.label} {'required'in c&&<em>(required)</em>}{'unavailable'in c&&<small>Not available</small>}</span></label>
 <div className="hc-column-tools"><button className="hc-icon" aria-label={`Move ${c.label} column up`} disabled={draft.order.indexOf(c.id)===0} onClick={()=>move(c.id,-1)}><ArrowUp size={13}/></button><button className="hc-icon" aria-label={`Move ${c.label} column down`} disabled={draft.order.indexOf(c.id)===draft.order.length-1} onClick={()=>move(c.id,1)}><ArrowDown size={13}/></button></div>
 </div>)}</div>
 <details className="hc-column-advanced"><summary>Layout options</summary><label className="hc-density">Row density<select aria-label="Row density" value={draft.density} onChange={e=>setDraft(p=>({...p,density:e.target.value as typeof p.density}))}><option value="compact">Compact</option><option value="comfortable">Comfortable</option></select></label>
 <p className="hc-muted hc-column-hint">Use arrows to reorder. Drag a table header edge to resize. Profile identifiers and actions stay accessible.</p></details>
 <footer><button className="hc-button" onClick={()=>setDraft(defaultProfileLayout())}>Reset</button><button className="hc-button" onClick={close}>Cancel</button><button className="hc-primary" onClick={()=>{if(allowProfileNavigation()&&save({layout:normalizeProfileLayout(draft)}))close();}}>Apply</button></footer></aside>;
}
