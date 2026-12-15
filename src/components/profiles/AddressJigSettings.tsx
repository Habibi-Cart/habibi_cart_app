import React from 'react';
import type { AddressJigOptions } from '../../types';
import { DEFAULT_HOUSE_DESCRIPTOR_FAMILIES, type HouseDescriptorFamily } from '../../utils/addressDraftFormats';

const FAMILY_OPTIONS: ReadonlyArray<{ id: HouseDescriptorFamily; label: string }> = [
  { id: 'floor', label: 'floor' },
  { id: 'position', label: 'position (Rear/Front/Side/Upper/Lower)' },
  { id: 'room', label: 'room' },
  { id: 'building', label: 'building' },
  { id: 'level', label: 'level' },
  { id: 'suite', label: 'suite (commercial)' }
];

export const AddressJigSettings: React.FC<{ value: AddressJigOptions; onChange: (value: AddressJigOptions) => void; secondaryOnly?: boolean }> = ({ value, onChange, secondaryOnly = false }) => {
  const activeFamilies = value.descriptorFamilies ?? [...DEFAULT_HOUSE_DESCRIPTOR_FAMILIES];
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 p-3 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300">
      {!secondaryOnly && (
        <>
          <label className="flex items-center gap-2">
            Address type
            <select
              aria-label="Address type"
              className="rounded-lg border bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
              value={value.addressType || ''}
              onChange={e => onChange({ ...value, addressType: (e.target.value as AddressJigOptions['addressType']) || undefined })}
            >
              <option value="">Detect from actual unit</option>
              <option value="house">House</option>
              <option value="apartment">Apartment / Unit</option>
            </select>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              aria-label="Generate hypothetical house secondary details"
              checked={value.allowSyntheticDescriptors === true}
              onChange={e => onChange({ ...value, allowSyntheticDescriptors: e.target.checked })}
            />
            <span>Generate residential house secondary details (Floor, Rear/Front/Side/Upper/Lower, Room, Building). These are unverified routing variations, not confirmed delivery information.</span>
          </label>
        </>
      )}
      {(secondaryOnly || value.allowSyntheticDescriptors === true) && (
        <fieldset className="space-y-2">
          <legend className="font-medium">Hypothetical house patterns</legend>
          <div className="flex flex-wrap gap-3">
            {FAMILY_OPTIONS.map(({ id, label }) => (
              <label key={id} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  aria-label={'Generate ' + id + ' patterns'}
                  checked={activeFamilies.includes(id)}
                  onChange={e =>
                    onChange({
                      ...value,
                      descriptorFamilies: e.target.checked
                        ? [...new Set([...activeFamilies, id])]
                        : activeFamilies.filter(f => f !== id)
                    })
                  }
                />
                {label}
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2">
            Numeric floors
            <select
              aria-label="Maximum numeric floor"
              className="rounded-lg border bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
              value={value.maxFloors ?? 3}
              onChange={e => onChange({ ...value, maxFloors: Number(e.target.value) as 1 | 2 | 3 })}
            >
              <option value={1}>1</option>
              <option value={2}>1 and 2</option>
              <option value={3}>1, 2 and 3</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="Add 3-letter Line 1 prefix"
              checked={value.addRandomPrefix === true}
              onChange={e => onChange({ ...value, addRandomPrefix: e.target.checked })}
            />
            Add 3-letter Line 1 prefix (e.g. BKP 123 Main St) for extra uniqueness
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="Vary street directionals"
              checked={value.varyDirectionals !== false}
              onChange={e => onChange({ ...value, varyDirectionals: e.target.checked })}
            />
            Vary street directionals (N ↔ North, SW ↔ Southwest)
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="Allow secondary on Address Line 1"
              checked={value.addUnitToLine1 !== false}
              onChange={e => onChange({ ...value, addUnitToLine1: e.target.checked })}
            />
            Allow secondary on Address Line 1
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="Allow secondary on Address Line 2"
              checked={value.addUnitToLine2 !== false}
              onChange={e => onChange({ ...value, addUnitToLine2: e.target.checked })}
            />
            Allow secondary on Address Line 2
          </label>
        </fieldset>
      )}
      <p>Existing apartments keep their original unit identity and number. Distinct semantic roots are used first before any reuse; requested profile quantity is separate from formatting availability. Delivery is unverified.</p>
    </div>
  );
};
