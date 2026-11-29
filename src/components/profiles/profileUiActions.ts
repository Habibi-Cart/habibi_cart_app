import type {ContextMenuItem} from '../common/ContextMenu';
import {allowProfileNavigation} from './profileUiPreferences';
/** Keep existing menu actions; protect a pending editor draft before leaving or mutating its source. */
export function guardProfileActions(items:ContextMenuItem[]):ContextMenuItem[]{return items.map(item=>'onSelect'in item&&!['Copy email','Copy name','Copy address'].includes(item.label)?{...item,onSelect:()=>{if(allowProfileNavigation())item.onSelect();}}:item);}
/** Compact already has the full embedded editor; Detailed retains its modal Edit action. */
export const compactProfileActions=(items:ContextMenuItem[])=>guardProfileActions(items.filter(i=>!('label'in i)||i.label!=='Edit profile'));
