import { useState } from 'react';
import { Copy, Check } from 'lucide-react';
export const CopyFieldButton = ({ value, label }: { value: string; label: string }) => {
 const [status, setStatus] = useState('');
 return <button type="button" disabled={!value} aria-label={`Copy ${label}`} title={status || `Copy ${label}`} className="shrink-0 rounded p-1 text-zinc-500 dark:text-slate-400 hover:text-purple-700 dark:hover:text-purple-400 disabled:opacity-30" onClick={async () => { try { await navigator.clipboard.writeText(value); setStatus('Copied!'); } catch { setStatus('Copy failed. Try again.'); } }}>
 {status === 'Copied!' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}<span role="status" className="sr-only">{status}</span></button>;
};