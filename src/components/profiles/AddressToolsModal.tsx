import React, { useState, useMemo } from 'react';
import {
  Check,
  RotateCcw,
  X,
  Zap,
  SlidersHorizontal} from 'lucide-react';
import type { AddressFormatOptions } from '../../utils/addressFormatter';
import { formatComponentAddress } from '../../utils/componentAddressGeneration';
import { addressDraftFormats } from '../../utils/addressDraftFormats';
import { addressVariationKey, orderAddressVariations, type AddressJigOptions, type AddressJig } from '../../utils/jigEngine';

interface AddressToolsModalProps {
  jigSettings?: AddressJigOptions;
  addressType?: 'house' | 'apartment';
  allowSyntheticDescriptors?: boolean;
  isOpen: boolean;
  onClose: () => void;
  originalAddress1: string;
  originalAddress2: string;
  onApply: (addr1: string, addr2: string, synthetic?: boolean, candidate?: AddressJig) => void;
}

export const AddressToolsModal: React.FC<AddressToolsModalProps> = ({
  jigSettings, addressType,
  allowSyntheticDescriptors,
  isOpen,
  onClose,
  originalAddress1,
  originalAddress2,
  onApply
}) => {
  const [activeTab, setActiveTab] = useState<'jigs' | 'standardize'>('jigs');

  // Standardization Options
  const [options, setOptions] = useState<AddressFormatOptions>({
    standardizeStreetSuffix: true,
    normalizeCapitalization: true,
    formatUnitInfo: true,
    moveUnitToLine2: true
  });

  // Selected Jig candidate state
  const [selectedJigIndex, setSelectedJigIndex] = useState<number>(0);
  const [includeHouseTags, setIncludeHouseTags] = useState<boolean>(() =>
    allowSyntheticDescriptors ?? (jigSettings?.allowSyntheticDescriptors ?? (addressType !== 'apartment' && !originalAddress2.trim()))
  );
  const [includeLine1Prefix, setIncludeLine1Prefix] = useState<boolean>(() => jigSettings?.addRandomPrefix === true);

  // Pre-generate rich jig options for this address using the unified draft format engine
  const jigOptions = useMemo(() => {
    const mergedOptions: AddressJigOptions = {
      addressType,
      ...jigSettings,
      allowSyntheticDescriptors: includeHouseTags,
      addRandomPrefix: includeLine1Prefix
    };
    const advanced = includeHouseTags || includeLine1Prefix;
    const origKey = addressVariationKey(originalAddress1, originalAddress2);
    const all = addressDraftFormats({ address1: originalAddress1, address2: originalAddress2 }, mergedOptions, advanced).candidates
      .filter(candidate => addressVariationKey(candidate.address1, candidate.address2) !== origKey);
    return orderAddressVariations(all, mergedOptions, () => 0.5).slice(0, 24);
  }, [originalAddress1, originalAddress2, addressType, jigSettings, includeHouseTags, includeLine1Prefix]);

  // Selected candidate or custom
  const currentJig = jigOptions[selectedJigIndex] || {
    address1: originalAddress1,
    address2: originalAddress2,
    description: 'Original only; no unused safe formats available.'
  };

  const standardizedResult = formatComponentAddress(originalAddress1, originalAddress2, options);

  if (!isOpen) return null;

  const toggleOption = (key: keyof AddressFormatOptions) => {
    setOptions(prev => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Address Jigging & Formatting Tools" className="fixed inset-0 z-[60] flex items-center justify-center bg-zinc-900/40 backdrop-blur-xs p-3">
      <div className="w-full max-w-2xl rounded-2xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden text-zinc-900 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-200 dark:border-slate-800 px-5 py-4 bg-white/80 dark:bg-slate-900/80">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800 text-purple-600 dark:text-purple-400">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-semibold text-zinc-900 dark:text-slate-100 text-sm">Address Jigging & Formatting Tools</h3>
              <p className="text-xs text-zinc-600 dark:text-slate-300">
                Vary street formatting and existing unit placement, or standardize postal abbreviations.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:text-zinc-800 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tab Toggle */}
        <div className="flex border-b border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-800/70 px-5 pt-2 gap-2 text-[13px] font-medium">
          <button
            type="button"
            onClick={() => setActiveTab('jigs')}
            className={`flex items-center gap-1.5 pb-2.5 border-b-2 transition-colors ${
              activeTab === 'jigs'
                ? 'border-purple-500 text-purple-700 dark:text-purple-400 font-semibold'
                : 'border-transparent text-zinc-600 dark:text-slate-300 hover:text-zinc-800 dark:hover:text-slate-100'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            <span>Select Address Variant ({jigOptions.length} Options)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('standardize')}
            className={`flex items-center gap-1.5 pb-2.5 border-b-2 transition-colors ${
              activeTab === 'standardize'
                ? 'border-purple-500 text-purple-700 dark:text-purple-400 font-semibold'
                : 'border-transparent text-zinc-600 dark:text-slate-300 hover:text-zinc-800 dark:hover:text-slate-100'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Standardization Rules (St, Ave, Caps)</span>
          </button>
        </div>

        {standardizedResult.limitation && <p role="status" className="px-5 pt-3 text-xs text-amber-700 dark:text-amber-300">{standardizedResult.limitation}</p>}
        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 text-[13px]">
          {activeTab === 'jigs' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-700 dark:text-slate-300">
                  Choose a formatting variant for: <span className="font-mono text-purple-700 dark:text-purple-400">{originalAddress1 || '<No Address>'}</span>
                </span>
                <span className="text-xs text-zinc-500 dark:text-slate-400">Preserves the supplied address</span>
              </div>

              <p className="text-[13px] text-zinc-600 dark:text-slate-300">Keeps your house number and real unit. Apartments vary Apt / Unit / # formats; houses can add natural residential secondary tags and optional 3-letter Line 1 prefixes. Delivery is not verified.</p>
              <div className="flex flex-wrap gap-3 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-800/50 px-3 py-2 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeHouseTags}
                    onChange={e => { setIncludeHouseTags(e.target.checked); setSelectedJigIndex(0); }}
                  />
                  <span>Residential house tags (Floor, Rear, Upper, Side…)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeLine1Prefix}
                    onChange={e => { setIncludeLine1Prefix(e.target.checked); setSelectedJigIndex(0); }}
                  />
                  <span>3-letter Line 1 prefixes (e.g. BKP 123 Main St)</span>
                </label>
              </div>
              {/* Jigs List */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
                {jigOptions.map((jig, idx) => {
                  const isSelected = selectedJigIndex === idx;

                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setSelectedJigIndex(idx)}
                      className={`text-left p-2.5 rounded-xl border transition-all text-[13px] flex flex-col justify-between ${
                        isSelected
                          ? 'border-purple-500 bg-purple-100/70 dark:bg-purple-950/70 text-zinc-900 dark:text-slate-100 shadow-xs'
                          : 'border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 hover:bg-zinc-100 dark:hover:bg-slate-800 hover:border-zinc-300 dark:hover:border-slate-700 text-zinc-700 dark:text-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full mb-1">
                        <span className="font-semibold text-xs text-purple-600 dark:text-purple-400 font-mono">
                          Option {idx + 1}
                        </span>
                        <span className="text-[11px] text-zinc-500 dark:text-slate-400">
                          {jig.description}
                        </span>
                      </div>
                      <div className="font-mono text-zinc-800 dark:text-slate-100">
                        {jig.address1}
                      </div>
                      {jig.address2 && (
                        <div className="font-mono text-zinc-600 dark:text-slate-300 text-xs">
                          Line 2: {jig.address2}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Selected Jig Live Preview Card */}
              <div className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 p-3 space-y-2 mt-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-xs uppercase tracking-wider text-zinc-600 dark:text-slate-300">
                    Selected Jig Result
                  </span>
                  <span className="text-xs text-purple-600 dark:text-purple-400 font-medium">
                    {currentJig.description}
                  </span>
                </div>
                <div className="font-mono text-[13px] space-y-1">
                  <div className="text-emerald-600 dark:text-emerald-400 font-semibold">
                    Address Line 1: {currentJig.address1}
                  </div>
                  <div className="text-emerald-600 dark:text-emerald-400">
                    Address Line 2: {currentJig.address2 || '<empty>'}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-zinc-600 dark:text-slate-300">
                Apply supported spelling and layout changes. Ambiguous input stays exactly as entered; delivery is unverified.
              </p>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-800/70 hover:bg-zinc-100/50 dark:hover:bg-slate-800/50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={options.standardizeStreetSuffix}
                    onChange={() => toggleOption('standardizeStreetSuffix')}
                    className="rounded border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-purple-600 dark:text-purple-400 focus:ring-0"
                  />
                  <span className="text-[13px] font-medium text-zinc-700 dark:text-slate-300">Standardize Street (Rd, St, Ave)</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-800/70 hover:bg-zinc-100/50 dark:hover:bg-slate-800/50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={options.normalizeCapitalization}
                    onChange={() => toggleOption('normalizeCapitalization')}
                    className="rounded border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-purple-600 dark:text-purple-400 focus:ring-0"
                  />
                  <span className="text-[13px] font-medium text-zinc-700 dark:text-slate-300">Uppercase street name</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-800/70 hover:bg-zinc-100/50 dark:hover:bg-slate-800/50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={options.formatUnitInfo}
                    onChange={() => toggleOption('formatUnitInfo')}
                    className="rounded border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-purple-600 dark:text-purple-400 focus:ring-0"
                  />
                  <span className="text-[13px] font-medium text-zinc-700 dark:text-slate-300">Format Unit (Apt, Ste, Fl)</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-800/70 hover:bg-zinc-100/50 dark:hover:bg-slate-800/50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={options.moveUnitToLine2}
                    onChange={() => toggleOption('moveUnitToLine2')}
                    className="rounded border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-purple-600 dark:text-purple-400 focus:ring-0"
                  />
                  <span className="text-[13px] font-medium text-zinc-700 dark:text-slate-300">Move Unit to Line 2</span>
                </label>
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-800 p-3 space-y-2 font-mono text-[13px]">
                <div>
                  <span className="text-zinc-500 dark:text-slate-400 block text-xs font-sans">Original:</span>
                  <span className="text-zinc-700 dark:text-slate-300">
                    {originalAddress1 || '<empty>'} {originalAddress2 ? `, ${originalAddress2}` : ''}
                  </span>
                </div>
                <div className="border-t border-zinc-200 dark:border-slate-800 pt-1.5">
                  <span className="text-purple-600 dark:text-purple-400 block text-xs font-sans font-medium">Standardized:</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{standardizedResult.formattedAddress1}</span>
                  {standardizedResult.formattedAddress2 && (
                    <span className="block text-emerald-600 dark:text-emerald-400 font-semibold mt-0.5">
                      Line 2: {standardizedResult.formattedAddress2}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-zinc-200 dark:border-slate-800 px-5 py-3.5 bg-white/80 dark:bg-slate-900/80">
          <button
            type="button"
            onClick={() => {
              onApply(originalAddress1, originalAddress2);
              onClose();
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] text-zinc-600 dark:text-slate-300 hover:text-zinc-800 dark:hover:text-slate-100 transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Restore Original
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-[13px] text-zinc-700 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 rounded transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeTab === 'jigs') {
                  onApply(currentJig.address1, currentJig.address2, 'synthetic' in currentJig && !!currentJig.synthetic, 'tier' in currentJig ? currentJig as AddressJig : undefined);
                } else {
                  onApply(standardizedResult.formattedAddress1, standardizedResult.formattedAddress2);
                }
                onClose();
              }}
              className="flex items-center gap-1.5 px-4 py-1.5 text-[13px] font-semibold rounded-xl bg-purple-600 hover:bg-purple-700 active:bg-purple-800 text-white transition-colors shadow-sm"
            >
              <Check className="h-3.5 w-3.5" />
              Apply {activeTab === 'jigs' ? 'Jig' : 'Formatting'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
