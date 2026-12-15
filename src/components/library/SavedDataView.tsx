import React, { useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  Mail,
  MapPin,
  Check,
  Copy,
  CopyPlus,
  X,
  Edit2,
  Zap,
  Upload,
  Download,
  FolderOpen, LayoutGrid, List, Ellipsis, Search, Bookmark, CreditCard, ArrowLeft, Eye, EyeOff
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { AddressJigOptions, SavedAddress, SavedList } from '../../types';
import { AddressJigSettings } from '../profiles/AddressJigSettings';
import { addressCsvTemplate, cleanSavedAddress, emailFileText, emailLists, listAccounts, parseAddressCsv, savedAddressesCsv, uniqueAccounts, validateEmailList } from '../../utils/savedLibrary';
import { formatAccount, parseAccounts } from '../../utils/quickGeneration';
import { saveExportFile } from '../../utils/profileExport';
import { CsvImportDialog } from '../common/CsvImportDialog';
import { EmailListDialog } from './EmailListDialog';
import { useContextMenu } from '../common/ContextMenu';
import { AccessibleDialog } from '../common/AccessibleDialog';
import { AddressCardAssignmentFields } from '../profiles/AddressCardAssignmentFields';
import { savedAddressCardIds } from '../../utils/addressCardAssignments';

const secondaryButton = 'flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 shadow-2xs transition-colors disabled:opacity-40';

export const SavedDataView: React.FC = () => {
  const {
    savedAddresses,
    cards,
    savedLists,
    addSavedAddress,
    addSavedAddresses,
    updateSavedAddress,
    deleteSavedAddress,
    addSavedList,
    updateSavedList,
    deleteSavedList,
    openAddressJigWizard,
    showToast
  } = useProfileStore(useShallow(s => ({
    savedAddresses: s.savedAddresses,
    cards: s.cards,
    savedLists: s.savedLists,
    addSavedAddress: s.addSavedAddress,
    addSavedAddresses: s.addSavedAddresses,
    updateSavedAddress: s.updateSavedAddress,
    deleteSavedAddress: s.deleteSavedAddress,
    addSavedList: s.addSavedList,
    updateSavedList: s.updateSavedList,
    deleteSavedList: s.deleteSavedList,
    openAddressJigWizard: s.openAddressJigWizard,
    showToast: s.showToast
  })));

  const [activeTab, setActiveTab] = useState<'addresses' | 'lists'>('addresses');
  const [addressView,setAddressView]=useState<'cards'|'list'>('cards');
  const [addressSearch,setAddressSearch]=useState('');
  const [addressSort,setAddressSort]=useState('recent');
  const context=useContextMenu();

  // Address Modal
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [duplicatingAddress, setDuplicatingAddress] = useState(false);
  const [addrModalOpen, setAddrModalOpen] = useState(false);
  const [addressEditorTab,setAddressEditorTab]=useState<'address'|'card'>('address');
  const [label, setLabel] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [address1, setAddress1] = useState('');
  const [address2, setAddress2] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [zip, setZip] = useState('');
  const [country, setCountry] = useState('US');
  const [addressJigOptions, setAddressJigOptions] = useState<AddressJigOptions>({});
  const [cardAssignment, setCardAssignment] = useState<SavedAddress['cardAssignment']>();
  const [addressImportOpen, setAddressImportOpen] = useState(false);
  const [addressError, setAddressError] = useState('');

  // Saved email lists: one email or email:password per line
  const savedEmailLists = emailLists(savedLists);
  const [renameList,setRenameList]=useState<{id:string;name:string}|null>(null);
  const [viewedListId,setViewedListId]=useState<string|null>(null);
  const viewedList=savedEmailLists.find(list=>list.id===viewedListId);
  const [groupSearch,setGroupSearch]=useState('');
  const [revealedGroupEmails,setRevealedGroupEmails]=useState<Set<string>>(new Set());
  const [newGroupEmail,setNewGroupEmail]=useState<{listId:string;email:string;password:string;error:string}|null>(null);
  const [openListId, setOpenListId] = useState<string | null>(null);
  const openList = savedEmailLists.find(list => list.id === openListId);
  const viewGroup=(list:SavedList)=>{setGroupSearch('');setRevealedGroupEmails(new Set());setViewedListId(list.id);};
  const listFile = useRef<HTMLInputElement>(null);
  const [listModalOpen, setListModalOpen] = useState(false);
  const [listName, setListName] = useState('');
  const [listItemsText, setListItemsText] = useState('');
  const [duplicatingList, setDuplicatingList] = useState<SavedList | null>(null);
  // Problems show once Save has been tried, then update as the list is edited.
  const [listSaveTried, setListSaveTried] = useState(false);
  const listCheck = validateEmailList(listName, listItemsText);

  const copyName = (name: string, existingNames: string[]) => {
    let next = `${name} (copy)`;
    let number = 2;
    while (existingNames.includes(next)) next = `${name} (copy ${number++})`;
    return next;
  };

  const openAddressEditor = (address: SavedAddress, duplicate = false) => {
    setEditingAddressId(duplicate ? null : address.id);
    setDuplicatingAddress(duplicate);
    setLabel(duplicate ? copyName(address.label, savedAddresses.map(item => item.label)) : address.label);
    setFirstName(address.firstName);
    setLastName(address.lastName);
    setPhone(address.phone);
    setAddress1(address.address1);
    setAddress2(address.address2 || '');
    setCity(address.city);
    setState(address.state);
    setZip(address.zip);
    setCountry(address.country);
    setAddressJigOptions(structuredClone(address.addressJigOptions || {}));
    setCardAssignment(address.cardAssignment ? { ...address.cardAssignment } : undefined);
    setAddressError('');
    setAddressEditorTab('address');
    setAddrModalOpen(true);
  };

  const copyToClipboard = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(message);
    } catch {
      showToast('Could not copy to clipboard.');
    }
  };

  const copyAddress = (address: SavedAddress) =>
    copyToClipboard(
      [
        `${address.firstName} ${address.lastName}`.trim(),
        address.address1,
        address.address2,
        [address.city, address.state, address.zip].filter(Boolean).join(' '),
        address.country,
        address.phone
      ]
        .filter(Boolean)
        .join('\n'),
      `Copied address "${address.label}" to clipboard.`
    );

  const handleSaveAddress = () => {
    // The same checks and corrections as imported addresses; a blank nickname uses address line 1.
    const { address, error } = cleanSavedAddress({ label, firstName, lastName, phone, address1, address2, city, state, zip, country: country || 'US' });
    if (!address) { setAddressError(error ?? 'Check the address.'); return; }
    const saveAddress = editingAddressId
      ? (value: Omit<SavedAddress, 'id'>) => updateSavedAddress(editingAddressId, value)
      : addSavedAddress;
    try {
      saveAddress({ ...address, addressJigOptions, ...(cardAssignment ? { cardAssignment } : {}) });
      showToast(`Saved address "${address.label}".`);
      setAddrModalOpen(false);
    } catch {
      setAddressError('Could not save this address. Resolve the storage error and try again.');
    }
  };

  const openListEditor = (list?: SavedList, imported?: { name: string; text: string }) => {
    setDuplicatingList(list ?? null);
    setListName(imported ? imported.name : list ? copyName(list.name, savedEmailLists.map(item => item.name)) : '');
    setListItemsText(imported ? imported.text : list ? list.items.join('\n') : '');
    setListSaveTried(false);
    setListModalOpen(true);
  };

  // An imported file opens the new-list dialog filled in, named after the file, to review before saving.
  const importListFile = async (file?: File) => {
    if (!file) return;
    try {
      // Repeats in the file are merged rather than reported line by line.
      const accounts = parseAccounts(emailFileText(await file.text()));
      const unique = uniqueAccounts(accounts);
      openListEditor(undefined, { name: file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim(), text: unique.map(formatAccount).join('\n') });
      if (unique.length < accounts.length) showToast(`${accounts.length - unique.length} repeated email${accounts.length - unique.length === 1 ? ' was' : 's were'} merged.`);
    }
    catch (e) { showToast(e instanceof Error ? e.message : 'The file could not be read.'); }
    finally { if (listFile.current) listFile.current.value = ''; }
  };

  const handleSaveList = () => {
    setListSaveTried(true);
    if (listCheck.errors.length) return;
    addSavedList({ name: listName.trim(), type: 'email', items: listCheck.accounts.map(formatAccount) });
    showToast(`Saved email list "${listName.trim()}" with ${listCheck.emails.length} email${listCheck.emails.length === 1 ? '' : 's'}.`);
    setListModalOpen(false);
  };

  const saveGroupEmail = () => {
    if (!newGroupEmail) return;
    const list = savedEmailLists.find(item => item.id === newGroupEmail.listId);
    const email = newGroupEmail.email.trim().toLowerCase();
    if (!list) { setNewGroupEmail(null); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setNewGroupEmail({ ...newGroupEmail, error: 'Enter a valid email address.' }); return;
    }
    const accounts = listAccounts(list);
    if (accounts.some(account => account.email.toLowerCase() === email)) {
      setNewGroupEmail({ ...newGroupEmail, error: 'This email is already in the group.' }); return;
    }
    try {
      updateSavedList(list.id, { items: [...accounts, { email, password: newGroupEmail.password }].map(formatAccount) });
      setNewGroupEmail(null);
      showToast(`Added ${email} to "${list.name}".`);
    } catch { setNewGroupEmail({ ...newGroupEmail, error: 'Could not save this email. Please try again.' }); }
  };

  const removeGroupEmail = (list: SavedList, email: string) => {
    if (!window.confirm(`Remove ${email} from "${list.name}"?`)) return;
    updateSavedList(list.id, { items: listAccounts(list).filter(account => account.email.toLowerCase() !== email.toLowerCase()).map(formatAccount) });
    showToast(`Removed ${email} from "${list.name}".`);
  };

  const cardNames=new Map(cards.map(card=>[card.id,card.nickname]));
  const addressCardDisplay=(address:SavedAddress)=>{const ids=savedAddressCardIds(address.cardAssignment);const existing=ids.filter(id=>cardNames.has(id));const missing=ids.length-existing.length;return {tone:missing?'missing':existing.length?'yes':'no',text:!ids.length?'No card linked':missing?existing.length?`${existing.length} linked · ${missing} unavailable`:'Linked card unavailable':existing.length===1?cardNames.get(existing[0])!:existing.length+' cards assigned'};};
  const displayedAddresses=savedAddresses.filter(a=>[a.label,a.firstName,a.lastName,a.address1,a.address2,a.city,a.state,a.zip,a.phone].join(' ').toLowerCase().includes(addressSearch.trim().toLowerCase()));
  if(addressSort==='recent')displayedAddresses.reverse();
  else displayedAddresses.sort((a,b)=>addressSort==='az'?a.label.localeCompare(b.label,undefined,{numeric:true,sensitivity:'base'}):b.label.localeCompare(a.label,undefined,{numeric:true,sensitivity:'base'}));
  const addressActions=(event:React.MouseEvent,addr:SavedAddress)=>context.open(event,[{label:'Edit address',icon:Edit2,onSelect:()=>openAddressEditor(addr)},{label:'Copy address',icon:Copy,onSelect:()=>copyAddress(addr)},{label:'Duplicate',icon:CopyPlus,onSelect:()=>openAddressEditor(addr,true)},{label:'Delete address',icon:Trash2,danger:true,onSelect:()=>{if(window.confirm(`Delete saved address "${addr.label}"?`))deleteSavedAddress(addr.id);}}]);
  return (
    <div className="hc-library-workspace flex-1 min-h-0 flex flex-col overflow-y-auto p-5 gap-4">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="hc-library-heading text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100"><Bookmark size={23}/>Saved Library</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {savedAddresses.length} saved addresses · {savedEmailLists.reduce((sum,list)=>sum+list.items.length,0)} saved emails
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5" hidden={activeTab==='lists'&&!!viewedList}>
          {activeTab === 'addresses' && (
            <button
              type="button"
              disabled={!savedAddresses.length}
              onClick={openAddressJigWizard}
              title="Pick saved addresses and how many jigs each, then create the profiles"
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-950 text-indigo-700 dark:text-indigo-300 transition-colors disabled:opacity-40"
            >
              <Zap className="h-3.5 w-3.5" />
              <span>Jig Addresses</span>
            </button>
          )}
          {activeTab === 'addresses' ? (
            <>
              <button type="button" onClick={() => setAddressImportOpen(true)} className={secondaryButton}>
                <Upload className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Import</span>
              </button>
              <button type="button" disabled={!savedAddresses.length} onClick={() => { void saveExportFile(savedAddressesCsv(savedAddresses), 'HabibiCart_Saved_Addresses.csv', 'text/csv', 'Export saved addresses').then(res => { if (!res.canceled) showToast(`Exported ${savedAddresses.length} saved addresses.`); }).catch(err => showToast(err instanceof Error ? err.message : 'Export failed.')); }} className={secondaryButton}>
                <Download className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Export</span>
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => listFile.current?.click()} className={secondaryButton}>
                <Upload className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Import</span>
              </button>
              <input ref={listFile} type="file" aria-label="Import email list file" accept=".txt,.csv,text/plain,text/csv" className="sr-only" onChange={e => void importListFile(e.target.files?.[0])} />
            </>
          )}
          {activeTab === 'addresses' ? (
            <button
              type="button"
              onClick={() => {
                setEditingAddressId(null);
                setDuplicatingAddress(false);
                setLabel('');
                setAddressJigOptions({});
                setCardAssignment(undefined);
                setFirstName('');
                setLastName('');
                setPhone('');
                setAddress1('');
                setAddress2('');
                setCity('');
                setState('');
                setZip('');
                setCountry('US');
                setAddressError('');
    setAddressEditorTab('address');
    setAddrModalOpen(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white shadow-xs transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Address</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openListEditor()}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white shadow-xs transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Group</span>
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="hc-library-tabs">
        <button
          type="button"
          aria-pressed={activeTab==='addresses'} onClick={() => {setActiveTab('addresses');setViewedListId(null);}}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
            activeTab === 'addresses'
              ? 'bg-white dark:bg-slate-900 font-semibold text-slate-900 dark:text-slate-100 shadow-2xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          <MapPin className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
          <span>Saved Addresses ({savedAddresses.length})</span>
        </button>

        <button
          type="button"
          aria-pressed={activeTab==='lists'} onClick={() => {setActiveTab('lists');setViewedListId(null);}}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
            activeTab === 'lists'
              ? 'bg-white dark:bg-slate-900 font-semibold text-slate-900 dark:text-slate-100 shadow-2xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          <Mail className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
          <span>Saved Emails ({savedEmailLists.reduce((sum,list)=>sum+list.items.length,0)})</span>
        </button>
      </div>

      {context.menu}
      {/* ADDRESSES TAB */}
      {activeTab === 'addresses' && <div className="hc-library-tools"><label className="hc-search"><Search size={16}/><input aria-label="Search saved addresses" placeholder="Search saved addresses…" value={addressSearch} onChange={e=>setAddressSearch(e.target.value)}/></label><select aria-label="Sort saved addresses" className="hc-vault-select" value={addressSort} onChange={e=>setAddressSort(e.target.value)}><option value="recent">Recently saved</option><option value="az">Label A–Z</option><option value="za">Label Z–A</option></select><div className="hc-view-toggle"><button aria-pressed={addressView==='cards'} onClick={()=>setAddressView('cards')}><LayoutGrid size={15}/>Cards</button><button aria-pressed={addressView==='list'} onClick={()=>setAddressView('list')}><List size={15}/>List</button></div></div>}
      {activeTab === 'addresses' && addressView==='list' && <div className="hc-vault-table-wrap"><table className="hc-vault-table" aria-label="Saved addresses"><thead><tr>{['Label','Recipient','Phone','Address','Country','Saved card','Actions'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{displayedAddresses.map(a=><tr key={a.id} onContextMenu={event=>addressActions(event,a)}><td><strong>{a.label}</strong></td><td>{[a.firstName,a.lastName].filter(Boolean).join(' ')||'—'}</td><td>{a.phone||'—'}</td><td>{[a.address1,a.address2,a.city,a.state,a.zip].filter(Boolean).join(', ')}</td><td>{a.country}</td><td>{addressCardDisplay(a).text}</td><td><button className="hc-icon" aria-label={'Actions for '+a.label} onClick={e=>addressActions(e,a)}><Ellipsis size={17}/></button></td></tr>)}</tbody></table>{!displayedAddresses.length&&<p className="p-5 text-xs text-slate-500">No saved addresses match your search.</p>}</div>}
      {activeTab === 'addresses' && addressView==='cards' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {displayedAddresses.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center bg-white/50 dark:bg-slate-900/50">
              <MapPin className="h-8 w-8 text-slate-400 dark:text-slate-500 mx-auto mb-2" />
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 text-sm">{savedAddresses.length?'No matching addresses':'No saved addresses'}</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                Save an address for convenient reference.
              </p>
            </div>
          ) : (
            displayedAddresses.map(addr => {
              const linked=addressCardDisplay(addr);
              return <article key={addr.id} aria-label={`Saved address ${addr.label}`} onContextMenu={e=>addressActions(e,addr)} className="hc-address-card">
                <span className="hc-address-card-icon"><MapPin size={18}/></span>
                <div className="hc-address-card-body"><h3>{addr.label}</h3><p className="hc-address-person">{[addr.firstName,addr.lastName].filter(Boolean).join(' ')}{addr.phone?' · '+addr.phone:''}</p><p>{[addr.address1,addr.address2].filter(Boolean).join(', ')}</p><p className="hc-address-city">{[addr.city,addr.state,addr.zip].filter(Boolean).join(' ')} · {addr.country}</p><span className="hc-address-link" data-linked={linked.tone}><CreditCard size={12}/>{linked.text}</span></div>
                <button type="button" className="hc-icon" aria-label={'Actions for '+addr.label} onClick={e=>addressActions(e,addr)}><Ellipsis size={17}/></button>
              </article>;
            })
          )}
        </div>
      )}

      {activeTab==='addresses'&&displayedAddresses.length>0&&<p className="hc-library-count">Showing {displayedAddresses.length} of {savedAddresses.length} addresses</p>}
      {/* LISTS TAB */}
      {activeTab === 'lists' && !viewedList && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {savedEmailLists.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center bg-white/50 dark:bg-slate-900/50">
              <Mail className="h-8 w-8 text-slate-400 dark:text-slate-500 mx-auto mb-2" />
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 text-sm">No saved emails</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                Save your emails as a list, then choose Saved Emails when creating profiles to use the ones not yet in that group.
              </p>
            </div>
          ) : (
            savedEmailLists.map(list => (
              <article key={list.id} aria-label={`Saved list ${list.name}`} className="hc-email-group-card" onContextMenu={e=>context.open(e,[{label:'Open group',icon:FolderOpen,onSelect:()=>viewGroup(list)},{label:'Edit group',icon:Edit2,onSelect:()=>setRenameList({id:list.id,name:list.name})},{label:'Duplicate group',icon:CopyPlus,onSelect:()=>openListEditor(list)},{label:'Copy emails',icon:Copy,onSelect:()=>copyToClipboard(listAccounts(list).map(a=>a.email).join('\n'),'Copied email addresses.')},{label:'Delete group',icon:Trash2,danger:true,onSelect:()=>{if(window.confirm(`Delete saved list "${list.name}"?`))deleteSavedList(list.id);}}])}>
                <button type="button" className="hc-email-group-open" onClick={()=>viewGroup(list)}><span className="hc-address-card-icon"><FolderOpen size={20}/></span><span><strong>{list.name}</strong><small>{list.items.length} email{list.items.length===1?'':'s'}</small></span></button>
                <button type="button" className="hc-icon" aria-label="Edit group" title="Rename group" onClick={()=>setRenameList({id:list.id,name:list.name})}><Edit2 size={15}/></button>
              </article>
            ))
          )}
        </div>
      )}

      {/* Add / Edit Address Modal */}
      {activeTab==='lists'&&viewedList&&<section className="hc-email-group-view" aria-label={'Email group '+viewedList.name}>
        <header>
          <button type="button" className="hc-button" onClick={()=>setViewedListId(null)}><ArrowLeft size={15}/>All groups</button>
          <div className="hc-email-group-title"><h2>{viewedList.name}</h2><p>{viewedList.items.length} saved emails</p></div>
          <button type="button" className="hc-icon" aria-label="Edit group" title="Edit group" onClick={()=>setRenameList({id:viewedList.id,name:viewedList.name})}><Edit2 size={15}/></button>
          <button type="button" className="hc-button" onClick={()=>copyToClipboard(listAccounts(viewedList).map(account=>account.email).join('\n'),`Copied ${viewedList.items.length} email addresses.`)}><Copy size={14}/>Copy emails</button>
          <button type="button" className="hc-button" onClick={()=>copyToClipboard(listAccounts(viewedList).map(formatAccount).join('\n'),`Copied ${viewedList.items.length} email and password lines.`)}><Copy size={14}/>Copy credentials</button>
          <button type="button" className="hc-button" onClick={()=>{const fname=`${viewedList.name.replace(/[^\w -]+/g,'').trim()||'emails'}.txt`; void saveExportFile(listAccounts(viewedList).map(formatAccount).join('\r\n')+'\r\n',fname,'text/plain','Export saved emails').then(res=>{if(!res.canceled)showToast(`Exported ${viewedList.items.length} saved emails to ${res.filename||fname}.`);}).catch(err=>showToast(err instanceof Error?err.message:'Export failed.'));}}><Download size={14}/>Export all</button>
          <button type="button" className="hc-button" onClick={()=>setOpenListId(viewedList.id)}><Upload size={14}/>Import &amp; manage</button>
          <button type="button" className="hc-primary" onClick={()=>setNewGroupEmail({listId:viewedList.id,email:'',password:'',error:''})}><Plus size={14}/>Add email</button>
        </header>
        <div className="hc-library-tools"><label className="hc-search"><Search size={15}/><input aria-label="Search group emails" value={groupSearch} onChange={e=>setGroupSearch(e.target.value)} placeholder="Search email addresses…"/></label></div>
        <div className="hc-vault-table-wrap"><table className="hc-vault-table" aria-label="Email group addresses"><thead><tr><th>Group</th><th>Email address</th><th>Saved password</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{listAccounts(viewedList).filter(account=>account.email.toLowerCase().includes(groupSearch.trim().toLowerCase())).map((account,index)=>{
          const revealed=revealedGroupEmails.has(account.email.toLowerCase());
          const actions=(event:React.MouseEvent)=>context.open(event,[{label:'Copy email',icon:Copy,onSelect:()=>copyToClipboard(account.email,'Copied email address.')},{label:'Copy email + password',icon:Copy,onSelect:()=>copyToClipboard(formatAccount(account),'Copied email and password.')},{label:'Remove email',icon:Trash2,danger:true,onSelect:()=>removeGroupEmail(viewedList,account.email)}]);
          return <tr key={account.email+index} onContextMenu={actions}><td>{viewedList.name}</td><td><strong>{account.email}</strong></td><td>{account.password?<span className="hc-saved-password"><span>{revealed?account.password:'••••••••'}</span><button type="button" className="hc-icon" aria-label={`${revealed?'Hide':'Show'} password for ${account.email}`} onClick={()=>setRevealedGroupEmails(current=>{const next=new Set(current),key=account.email.toLowerCase();if(next.has(key))next.delete(key);else next.add(key);return next;})}>{revealed?<EyeOff size={14}/>:<Eye size={14}/>}</button></span>:<span className="text-slate-400">Not saved</span>}</td><td><button type="button" className="hc-icon" aria-label={`Actions for ${account.email}`} onClick={actions}><Ellipsis size={16}/></button></td></tr>;
        })}</tbody></table></div>
      </section>}
      {addrModalOpen && (
        <AccessibleDialog label="Saved address" onClose={()=>setAddrModalOpen(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-3">
          <div className="hc-address-editor w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 animate-in">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-5 py-3.5 bg-slate-50/50 dark:bg-slate-800/50">
              <div className="hc-address-modal-heading"><span className="hc-address-card-icon"><MapPin size={19}/></span><div><h3 className="font-semibold text-slate-900 dark:text-slate-100 text-base">
                {editingAddressId ? 'Edit Address' : duplicatingAddress ? 'Duplicate Address' : 'Add Saved Address'}
              </h3><p className="text-xs text-slate-500 dark:text-slate-400">Recipient and shipping information</p></div></div>
              <button
                type="button"
                aria-label="Close address editor"
                onClick={() => setAddrModalOpen(false)}
                className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="hc-address-editor-tabs" role="tablist" aria-label="Address editor sections" onKeyDown={event=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;event.preventDefault();const next=event.key==="Home"?"address":event.key==="End"?"card":addressEditorTab==="address"?"card":"address";setAddressEditorTab(next);event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next==="address"?0:1]?.focus();}}><button type="button" role="tab" tabIndex={addressEditorTab==='address'?0:-1} aria-selected={addressEditorTab==='address'} onClick={()=>setAddressEditorTab('address')}><MapPin size={15}/>Address details</button><button type="button" role="tab" tabIndex={addressEditorTab==='card'?0:-1} aria-selected={addressEditorTab==='card'} onClick={()=>setAddressEditorTab('card')}><CreditCard size={15}/>Linked card</button></nav>
            <div className="hc-address-editor-body p-5 space-y-3.5 text-xs" role="tabpanel" aria-label="Address details" hidden={addressEditorTab!=='address'}>
              <div className="space-y-1">
                <label className="text-slate-600 dark:text-slate-300 font-medium">Nickname (optional)</label>
                <input
                  data-dialog-focus
                  type="text"
                  aria-label="Saved address label"
                  value={label}
                  onChange={e => setLabel(e.target.value)}
                  placeholder="Uses address line 1 if left blank"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">First Name</label>
                  <input
                    type="text"
                    value={firstName}
                    onChange={e => setFirstName(e.target.value)}
                    placeholder="John"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">Last Name</label>
                  <input
                    type="text"
                    value={lastName}
                    onChange={e => setLastName(e.target.value)}
                    placeholder="Smith"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">Address Line 1</label>
                  <input
                    type="text"
                    value={address1}
                    onChange={e => setAddress1(e.target.value)}
                    placeholder="123 Main St"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">Address Line 2 (Apt / Ste)</label>
                  <input
                    type="text"
                    value={address2}
                    onChange={e => setAddress2(e.target.value)}
                    placeholder="Suite 200"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2">
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">City</label>
                  <input
                    type="text"
                    value={city}
                    onChange={e => setCity(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">State</label>
                  <input
                    type="text"
                    maxLength={2}
                    value={state}
                    onChange={e => setState(e.target.value.toUpperCase())}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 uppercase text-center focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">ZIP</label>
                  <input
                    type="text"
                    value={zip}
                    onChange={e => setZip(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 font-mono text-center focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">Country</label>
                  <input
                    type="text"
                    value={country}
                    onChange={e => setCountry(e.target.value.toUpperCase())}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 uppercase text-center focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-slate-600 dark:text-slate-300 font-medium">Phone Number</label>
                <input
                  type="text"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  placeholder="(555) 555-5555"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="pt-1"><AddressJigSettings value={addressJigOptions} onChange={setAddressJigOptions}/></div>
            </div>
            <div className="hc-address-editor-body p-5 space-y-3 text-xs" role="tabpanel" aria-label="Linked card" hidden={addressEditorTab!=='card'}>
              <h3 className="font-semibold text-sm">Existing linked card</h3>
              <AddressCardAssignmentFields value={cardAssignment} cards={cards} label="Saved address" onChange={setCardAssignment}/>
              <p className="text-xs text-slate-500">Optional default for Address-Specific Assignment. Changing it does not rewrite existing profiles or saved cards. Card billing stays separate from shipping.</p>
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 px-5 py-3 bg-slate-50/50 dark:bg-slate-800/50">
              <button
                type="button"
                onClick={() => setAddrModalOpen(false)}
                className="px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
              >
                Cancel
              </button>
              {addressError && <p role="alert" className="mr-auto pr-3 text-xs text-red-600 dark:text-red-400">{addressError}</p>}
              <button
                type="button"
                onClick={handleSaveAddress}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Save Address</span>
              </button>
            </div>
          </div>
        </AccessibleDialog>
      )}

      {/* Add / Edit List Modal */}
      {listModalOpen && (
        <div role="dialog" aria-modal="true" aria-label="Saved email list" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-3">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 animate-in">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-5 py-3.5 bg-slate-50/50 dark:bg-slate-800/50">
              <h3 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                {duplicatingList ? 'Duplicate Email List' : 'Add Email List'}
              </h3>
              <button
                type="button"
                onClick={() => setListModalOpen(false)}
                className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="space-y-1">
                <label htmlFor="saved-email-list-name" className="text-slate-600 dark:text-slate-300 font-medium">List Name</label>
                <input
                  id="saved-email-list-name"
                  type="text"
                  value={listName}
                  onChange={e => setListName(e.target.value)}
                  placeholder="e.g. Catchall Emails"
                  aria-invalid={listSaveTried && !listName.trim()}
                  className={`w-full rounded-lg border bg-slate-50/70 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none ${listSaveTried && !listName.trim() ? 'border-red-400 dark:border-red-700' : 'border-slate-200 dark:border-slate-800'}`}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="saved-email-list-items" className="text-slate-600 dark:text-slate-300 font-medium">Emails, one per line: email or email:password</label>
                <textarea
                  id="saved-email-list-items"
                  rows={8}
                  value={listItemsText}
                  onChange={e => setListItemsText(e.target.value)}
                  placeholder={'john@example.com\njane@example.com:account-password'}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/70 p-3 font-mono text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{listCheck.emails.length} email{listCheck.emails.length === 1 ? '' : 's'}, {listCheck.accounts.filter(a => a.password).length} with a password (optional; it fills the profile's account password). When creating profiles, Saved Emails uses the ones not yet in the destination group.</p>
              </div>

              {listSaveTried && listCheck.errors.length > 0 && (
                <div role="alert" className="space-y-0.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-2.5 text-red-700 dark:text-red-300">
                  {listCheck.errors.slice(0, 6).map(message => <p key={message}>{message}</p>)}
                  {listCheck.errors.length > 6 && <p>…and {listCheck.errors.length - 6} more.</p>}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 px-5 py-3 bg-slate-50/50 dark:bg-slate-800/50">
              <button
                type="button"
                onClick={() => setListModalOpen(false)}
                className="px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveList}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Save Email List</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {addressImportOpen && (
        <CsvImportDialog
          title="Import Addresses"
          intro="One address per row: nickname, first and last name, address lines, city, state, ZIP, country and phone. Only the address, city, state and ZIP are required; a blank nickname uses address line 1. Phones like 1231231234 and state names are corrected for you."
          templateName="HabibiCart_Address_Template.csv"
          template={addressCsvTemplate()}
          noun={['address', 'addresses']}
          read={async text => { const { addresses, errors } = parseAddressCsv(text); return { items: addresses, errors }; }}
          describe={a => `${a.label} · ${[a.address1, a.address2].filter(Boolean).join(', ')}, ${a.city}, ${a.state} ${a.zip}${a.firstName || a.lastName ? ` · ${`${a.firstName} ${a.lastName}`.trim()}` : ''}${a.phone ? ` · ${a.phone}` : ''}`}
          onImport={items => { addSavedAddresses(items); showToast(`Imported ${items.length} address${items.length === 1 ? '' : 'es'}.`); }}
          onClose={() => setAddressImportOpen(false)}
        />
      )}

      {renameList&&<AccessibleDialog label="Rename email group" onClose={()=>setRenameList(null)} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"><form className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 space-y-3 dark:border-slate-700 dark:bg-slate-900" onSubmit={event=>{event.preventDefault();const name=renameList.name.trim();if(!name)return;if(savedEmailLists.some(list=>list.id!==renameList.id&&list.name.toLowerCase()===name.toLowerCase())){showToast('A group already has this name.');return;}try{updateSavedList(renameList.id,{name});setRenameList(null);showToast('Group renamed.');}catch{showToast('Could not rename the group. Please try again.');}}}><h2 className="font-semibold">Rename group</h2><label className="grid gap-1 text-xs">Group name<input data-dialog-focus aria-label="Group name" className="hc-vault-select" value={renameList.name} onChange={e=>setRenameList({...renameList,name:e.target.value})}/></label><div className="flex justify-end gap-2"><button type="button" className="hc-button" onClick={()=>setRenameList(null)}>Cancel</button><button type="submit" className="hc-primary" disabled={!renameList.name.trim()}>Save name</button></div></form></AccessibleDialog>}
      {newGroupEmail&&<AccessibleDialog label="Add saved email" onClose={()=>setNewGroupEmail(null)} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"><form className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 space-y-3 dark:border-slate-700 dark:bg-slate-900" onSubmit={event=>{event.preventDefault();saveGroupEmail();}}><h2 className="font-semibold">Add email</h2><p className="text-xs text-slate-500">Add one email to {savedEmailLists.find(list=>list.id===newGroupEmail.listId)?.name}.</p><label className="grid gap-1 text-xs">Email address<input data-dialog-focus type="email" aria-label="Saved email address" className="hc-vault-select" value={newGroupEmail.email} onChange={e=>setNewGroupEmail({...newGroupEmail,email:e.target.value,error:''})}/></label><label className="grid gap-1 text-xs">Password (optional)<input type="password" aria-label="Saved email password" className="hc-vault-select" value={newGroupEmail.password} onChange={e=>setNewGroupEmail({...newGroupEmail,password:e.target.value,error:''})}/></label>{newGroupEmail.error&&<p role="alert" className="text-xs text-red-600 dark:text-red-400">{newGroupEmail.error}</p>}<div className="flex justify-end gap-2"><button type="button" className="hc-button" onClick={()=>setNewGroupEmail(null)}>Cancel</button><button type="submit" className="hc-primary">Add email</button></div></form></AccessibleDialog>}
      {openList && <EmailListDialog list={openList} onClose={() => setOpenListId(null)} />}
    </div>
  );
};
