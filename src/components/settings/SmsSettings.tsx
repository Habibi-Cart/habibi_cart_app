import React, { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, Loader2, RefreshCw, ShieldCheck, Smartphone, Star, Trash2 } from 'lucide-react';
import type { SmsProviderId, SmsProviderInfo, SmsSettingsState } from '../../types/desktop';
import { useProfileStore } from '../../store/useProfileStore';

const FALLBACK_PROVIDERS: SmsProviderInfo[] = [
  { id: '5sim', name: '5sim', requiresUsername: false, supportsCustomBaseUrl: false, docsHint: '5sim.net API Key', configured: false, maskedKey: '', username: '', baseUrl: '', isDefault: false, lastBalance: null, lastCurrency: 'RUB', lastCheckedAt: null },
  { id: 'smspool', name: 'SMSPool', requiresUsername: false, supportsCustomBaseUrl: false, docsHint: 'SMSPool API Key', configured: false, maskedKey: '', username: '', baseUrl: '', isDefault: false, lastBalance: null, lastCurrency: 'USD', lastCheckedAt: null },
  { id: 'wealthsms', name: 'Wealth SMS', requiresUsername: false, supportsCustomBaseUrl: true, docsHint: 'Wealth SMS API Key', configured: false, maskedKey: '', username: '', baseUrl: '', isDefault: false, lastBalance: null, lastCurrency: 'USD', lastCheckedAt: null },
  { id: 'textverified', name: 'TextVerified', requiresUsername: true, supportsCustomBaseUrl: false, docsHint: 'TextVerified v2 API Key + Account Email', configured: false, maskedKey: '', username: '', baseUrl: '', isDefault: false, lastBalance: null, lastCurrency: 'USD', lastCheckedAt: null },
  { id: 'gearsms', name: 'GearSMS', requiresUsername: false, supportsCustomBaseUrl: false, docsHint: 'GearSMS API Key (Settings → API Access)', configured: false, maskedKey: '', username: '', baseUrl: '', isDefault: false, lastBalance: null, lastCurrency: 'USD', lastCheckedAt: null }
];

interface DraftFields {
  apiKey: string;
  username: string;
  baseUrl: string;
  showKey: boolean;
}

export const SmsSettings: React.FC = () => {
  const showToast = useProfileStore(s => s.showToast);
  const [state, setState] = useState<SmsSettingsState>({ defaultProvider: null, providers: FALLBACK_PROVIDERS });
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, DraftFields>>({});
  const [savingId, setSavingId] = useState<SmsProviderId | null>(null);
  const [checkingId, setCheckingId] = useState<SmsProviderId | null>(null);
  const [providerErrors, setProviderErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState('');

  const desktopSms = window.desktopApp?.sms;

  const syncDraftsFromState = (next: SmsSettingsState) => {
    setDrafts(prev => {
      const updated = { ...prev };
      for (const p of next.providers) {
        updated[p.id] = {
          apiKey: '',
          username: p.username || prev[p.id]?.username || '',
          baseUrl: p.baseUrl || prev[p.id]?.baseUrl || '',
          showKey: prev[p.id]?.showKey ?? false
        };
      }
      return updated;
    });
  };

  useEffect(() => {
    let active = true;
    async function load() {
      if (!desktopSms) {
        setLoading(false);
        return;
      }
      try {
        const res = await desktopSms.list();
        if (!active) return;
        if (res.error) {
          setGlobalError(res.error);
        } else if (res.value) {
          setState(res.value);
          syncDraftsFromState(res.value);
        }
      } catch {
        if (active) setGlobalError('Could not load SMS provider settings.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [desktopSms]);

  const updateDraft = (id: SmsProviderId, patch: Partial<DraftFields>) => {
    setDrafts(prev => ({
      ...prev,
      [id]: {
        apiKey: prev[id]?.apiKey ?? '',
        username: prev[id]?.username ?? '',
        baseUrl: prev[id]?.baseUrl ?? '',
        showKey: prev[id]?.showKey ?? false,
        ...patch
      }
    }));
    setProviderErrors(prev => ({ ...prev, [id]: '' }));
  };

  const handleSave = async (provider: SmsProviderInfo, setAsDefault = false) => {
    if (!desktopSms) return;
    const draft = drafts[provider.id] || { apiKey: '', username: provider.username, baseUrl: provider.baseUrl, showKey: false };
    setSavingId(provider.id);
    setProviderErrors(prev => ({ ...prev, [provider.id]: '' }));
    try {
      const res = await desktopSms.saveProvider({
        providerId: provider.id,
        apiKey: draft.apiKey.trim() || undefined,
        username: provider.requiresUsername ? draft.username.trim() : undefined,
        baseUrl: provider.supportsCustomBaseUrl ? draft.baseUrl.trim() : undefined,
        setAsDefault
      });
      if (res.error) {
        setProviderErrors(prev => ({ ...prev, [provider.id]: res.error! }));
      } else if (res.value) {
        setState(res.value);
        syncDraftsFromState(res.value);
        showToast(`Saved ${provider.name} API settings.`);
      }
    } finally {
      setSavingId(null);
    }
  };

  const handleCheckBalance = async (provider: SmsProviderInfo) => {
    if (!desktopSms) return;
    setCheckingId(provider.id);
    setProviderErrors(prev => ({ ...prev, [provider.id]: '' }));
    try {
      const res = await desktopSms.checkBalance({ providerId: provider.id });
      if (res.error) {
        setProviderErrors(prev => ({ ...prev, [provider.id]: res.error! }));
      } else if (res.value) {
        setState(res.value.settings);
        showToast(`${provider.name} balance: ${res.value.formatted}`);
      }
    } finally {
      setCheckingId(null);
    }
  };

  const handleSetDefault = async (provider: SmsProviderInfo) => {
    if (!desktopSms) return;
    setSavingId(provider.id);
    setProviderErrors(prev => ({ ...prev, [provider.id]: '' }));
    try {
      const res = await desktopSms.setDefault({ providerId: provider.id });
      if (res.error) {
        setProviderErrors(prev => ({ ...prev, [provider.id]: res.error! }));
      } else if (res.value) {
        setState(res.value);
        showToast(`${provider.name} set as default SMS provider.`);
      }
    } finally {
      setSavingId(null);
    }
  };

  const handleRemove = async (provider: SmsProviderInfo) => {
    if (!desktopSms) return;
    setSavingId(provider.id);
    setProviderErrors(prev => ({ ...prev, [provider.id]: '' }));
    try {
      const res = await desktopSms.removeProvider({ providerId: provider.id });
      if (res.error) {
        setProviderErrors(prev => ({ ...prev, [provider.id]: res.error! }));
      } else if (res.value) {
        setState(res.value);
        syncDraftsFromState(res.value);
        showToast(`Disconnected ${provider.name}.`);
      }
    } finally {
      setSavingId(null);
    }
  };

  const defaultProviderInfo = state.providers.find(p => p.id === state.defaultProvider);
  const gearSmsProvider = state.providers.find(p => p.id === 'gearsms');

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-900/60 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Smartphone className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-semibold text-sm text-slate-900 dark:text-white">Default SMS Provider</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Used automatically for SMS verification when a task does not choose a specific provider. API keys are encrypted locally on this computer.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {defaultProviderInfo ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <Star size={12} className="fill-current" />
                {defaultProviderInfo.name}
                {defaultProviderInfo.lastBalance ? ` · ${defaultProviderInfo.lastBalance}` : ''}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 px-3 py-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                No default connected
              </span>
            )}
          </div>
        </div>
        {!desktopSms && (
          <p className="mt-3 text-xs text-amber-600 dark:text-amber-400">
            SMS API settings are available inside the Habibi Cart desktop app.
          </p>
        )}
        {desktopSms && gearSmsProvider?.configured && (
          <p className="mt-3 text-xs text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 rounded-lg px-3 py-2">
            <strong>Note:</strong>{' '}
            {defaultProviderInfo?.id === 'gearsms'
              ? 'GearSMS is your current default provider and uses '
              : 'When GearSMS is used, it requests '}
            <strong>Tier 2</strong> numbers first. Tier 2 may bill immediately when the number is allocated &mdash; if
            the verification is not completed, the charge is usually non-refundable.
          </p>
        )}
        {globalError && (
          <p className="mt-3 text-xs text-red-600 dark:text-red-400" role="alert">{globalError}</p>
        )}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 px-2 py-4">
          <Loader2 size={14} className="animate-spin" />
          <span>Loading SMS providers...</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5">
          {state.providers.map(provider => {
            const draft = drafts[provider.id] || { apiKey: '', username: provider.username, baseUrl: provider.baseUrl, showKey: false };
            const isSaving = savingId === provider.id;
            const isChecking = checkingId === provider.id;
            const err = providerErrors[provider.id];

            return (
              <div
                key={provider.id}
                className={`rounded-2xl border bg-white dark:bg-slate-900/90 p-4 space-y-3 shadow-2xs transition-colors ${
                  provider.isDefault
                    ? 'border-indigo-300 dark:border-indigo-700/80 ring-1 ring-indigo-500/15'
                    : 'border-slate-200/80 dark:border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="h-8 w-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 flex-none">
                      <KeyRound size={15} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-semibold text-sm text-slate-900 dark:text-white">{provider.name}</h4>
                        {provider.configured ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            <ShieldCheck size={11} />
                            Connected
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            Not connected
                          </span>
                        )}
                        {provider.isDefault && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/80 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                            <Star size={10} className="fill-current" />
                            Default
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {provider.configured
                          ? `Saved key: ${provider.maskedKey}${provider.lastBalance ? ` · Balance: ${provider.lastBalance}` : ''}`
                          : provider.docsHint}
                      </p>
                      {provider.id === 'gearsms' && !provider.configured && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
                          Uses Tier 2 numbers first; allocated numbers may bill immediately and are usually non-refundable.
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {provider.configured && (
                      <>
                        <button
                          type="button"
                          disabled={!desktopSms || isChecking || isSaving}
                          onClick={() => void handleCheckBalance(provider)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-indigo-300 dark:hover:border-indigo-700 disabled:opacity-50"
                        >
                          {isChecking ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                          <span>Check Balance</span>
                        </button>
                        {!provider.isDefault && (
                          <button
                            type="button"
                            disabled={!desktopSms || isSaving}
                            onClick={() => void handleSetDefault(provider)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100/70 dark:hover:bg-indigo-950/70 disabled:opacity-50"
                          >
                            <Star size={12} />
                            <span>Set Default</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!desktopSms || isSaving}
                          onClick={() => void handleRemove(provider)}
                          title={`Disconnect ${provider.name}`}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50"
                        >
                          <Trash2 size={12} />
                          <span>Remove</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  {provider.requiresUsername && (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">Account Email / Username</span>
                      <input
                        type="text"
                        value={draft.username}
                        onChange={e => updateDraft(provider.id, { username: e.target.value })}
                        placeholder="you@example.com"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                      />
                    </label>
                  )}

                  <label className={`block space-y-1 ${!provider.requiresUsername && !provider.supportsCustomBaseUrl ? 'sm:col-span-2' : ''}`}>
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      {provider.configured ? 'Replace API Key' : 'API Key'}
                    </span>
                    <div className="relative flex items-center">
                      <input
                        type={draft.showKey ? 'text' : 'password'}
                        value={draft.apiKey}
                        onChange={e => updateDraft(provider.id, { apiKey: e.target.value })}
                        placeholder={provider.configured ? 'Leave blank to keep saved key' : `Enter ${provider.name} API key`}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 pl-3 pr-9 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                      />
                      <button
                        type="button"
                        onClick={() => updateDraft(provider.id, { showKey: !draft.showKey })}
                        aria-label={draft.showKey ? 'Hide API key' : 'Show API key'}
                        className="absolute right-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        {draft.showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>

                  {provider.supportsCustomBaseUrl && (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">API Base URL (optional)</span>
                      <input
                        type="url"
                        value={draft.baseUrl}
                        onChange={e => updateDraft(provider.id, { baseUrl: e.target.value })}
                        placeholder="https://api.wealthsms.com"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                      />
                    </label>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {provider.lastBalance && (
                      <span>
                        Last balance: <strong className="text-slate-800 dark:text-slate-100">{provider.lastBalance}</strong>
                        {provider.lastCheckedAt ? ` (${new Date(provider.lastCheckedAt).toLocaleTimeString()})` : ''}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!desktopSms || isSaving || (!draft.apiKey.trim() && !provider.configured)}
                      onClick={() => void handleSave(provider, false)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
                    >
                      {isSaving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                      <span>{provider.configured ? 'Update' : 'Connect'}</span>
                    </button>
                    {!provider.isDefault && !provider.configured && (
                      <button
                        type="button"
                        disabled={!desktopSms || isSaving || !draft.apiKey.trim()}
                        onClick={() => void handleSave(provider, true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 disabled:opacity-50"
                      >
                        <Star size={12} />
                        <span>Connect &amp; Set Default</span>
                      </button>
                    )}
                  </div>
                </div>

                {err && (
                  <p className="text-xs text-red-600 dark:text-red-400 bg-red-50/70 dark:bg-red-950/30 border border-red-200/80 dark:border-red-900/60 rounded-lg px-3 py-2" role="alert">
                    {err}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
