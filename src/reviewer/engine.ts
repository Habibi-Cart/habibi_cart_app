import { formatAddress } from '../utils/addressFormatter';
import { formatPhoneNumber, normalizeName } from '../utils/nameNormalizer';
import { US_STATES } from '../utils/validator';
import {
  detectTemplate,
  mappingConflicts,
  isIdentifierColumn,
  normalizeIdentifierRows,
  parseSource,
  serializeSource,
  zipOutputs,
  type SourceDocument
} from './formats';
import {
  DEFAULT_RULES,
  REVIEW_FIELDS,
  type Field,
  type DuplicateClassification,
  type ExportCheck,
  type Fix,
  type HistoryItem,
  type Mapping,
  type ProgressCallback,
  type Query,
  type QueryResult,
  type ReviewIssue,
  type ReviewRow,
  type ReviewRules,
  type SessionInfo,
  type Values
} from './types';

interface RecordState {
  id: string;
  sourceId: string;
  index: number;
  edits: Values;
  removed: boolean;
  reviewed: boolean;
  rejected: Set<string>;
  issues: ReviewIssue[];
  fixes: Fix[];
  duplicates: Field[];
  confidence: ReviewRow['confidence'];
  groupId: string;
  duplicateCount: number;
  score: number;
  classification?: DuplicateClassification;
  sharedKeys?: string[];
}
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const clean = (value: string) =>
  value
    .replace(/[\u200B\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
const sensitive = (column: string) =>
  /cvv|cvc|security.?code|card.?number|cc.?number|^pan$|password|card.?token/i.test(
    column
  );
const mask = (value: string) =>
  value.replace(
    /(?:\d[ -]?){12,19}/g,
    (match) => `••••${match.replace(/\D/g, '').slice(-4)}`
  );
const text = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if ('richText' in value)
      return (value as any).richText.map((part: any) => part.text).join('');
    if ('formula' in value || 'sharedFormula' in value)
      return String((value as any).result ?? '[Formula]');
    if (value instanceof Date) return value.toISOString();
    return '[Structured value]';
  }
  return String(value);
};
const normalizedPhone = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1')
    ? digits.slice(1)
    : digits;
};
const normalizedEmail = (value: string) => {
  const email = clean(value).toLowerCase();
  const match = email.match(/^([^@]+)@(gmail.com|googlemail.com)$/);
  return match
    ? `${match[1].split('+')[0].replace(/\./g, '')}@gmail.com`
    : email;
};
const addressKey = (
  line1: string,
  line2: string,
  city: string,
  state: string,
  zip: string,
  country: string
) => {
  if (!line1 || !city || !zip) return '';
  const formatted = formatAddress(line1, line2);
  return [
    formatted.formattedAddress1,
    formatted.formattedAddress2,
    city,
    state,
    zip,
    country || 'US'
  ]
    .map((value) => clean(value).toLowerCase().replace(/[.,]/g, ''))
    .join('|');
};

export class ReviewSession {
  sources: SourceDocument[] = [];
  records: RecordState[] = [];
  history: HistoryItem[] = [];
  rules: ReviewRules = structuredClone(DEFAULT_RULES);
  cancelled = false;
  private sequence = 0;
  // Only salted fingerprints are retained; raw shared identifiers never leave the worker.
  private decisions = new Map<string, DuplicateClassification>();
  private conflictIndex = new Map<string, Field[]>();
  private identifierIndex = new Map<string, string[]>();
  private sourceIndex = new Map<string, SourceDocument>();
  private salt = Array.from(crypto.getRandomValues(new Uint8Array(16))).join(
    ','
  );
  private check() {
    if (this.cancelled)
      throw new Error(
        'Operation cancelled. Completed imports remain available; changes from the cancelled batch were reverted.'
      );
  }
  private async progress(
    phase: string,
    done: number,
    total: number,
    callback?: ProgressCallback
  ) {
    if (done % 128 === 0 || done === total) {
      callback?.({ phase, done, total });
      await pause();
      this.check();
    }
  }
  private source(record: RecordState) {
    return this.sourceIndex.get(record.sourceId)!;
  }
  private raw(record: RecordState, original = false): Values {
    return original
      ? this.source(record).rows[record.index]
      : { ...this.source(record).rows[record.index], ...record.edits };
  }
  private mapped(
    record: RecordState,
    original = false
  ): Partial<Record<Field, string>> {
    const source = this.source(record),
      raw = this.raw(record, original);
    return Object.fromEntries(
      Object.entries(source.mapping).map(([field, column]) => [
        field,
        text(raw[column!])
      ])
    ) as Partial<Record<Field, string>>;
  }
  private async token(value: string) {
    return Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(this.salt + value)
        )
      )
    )
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  async importFiles(
    files: { name: string; bytes: Uint8Array }[],
    callback?: ProgressCallback
  ): Promise<string[]> {
    const staged: SourceDocument[] = [],
      errors: string[] = [];
    for (const [index, file] of files.entries()) {
      this.check();
      try {
        staged.push(
          ...(await parseSource(
            file.name,
            file.bytes,
            `source-${++this.sequence}`
          ))
        );
      } catch (error) {
        errors.push(
          `${file.name}: ${error instanceof Error ? error.message : 'Import failed.'}`
        );
      }
      callback?.({
        phase: 'Importing files',
        done: index + 1,
        total: files.length
      });
      await pause();
    }
    this.check();
    for (const source of staged) {
      this.sources.push(source);
      this.sourceIndex.set(source.id, source);
      this.conflictIndex.set(source.id, mappingConflicts(source.columns));
      this.identifierIndex.set(source.id, source.columns.filter(column => isIdentifierColumn(column, source.mapping)));
      source.rows.forEach((_, index) =>
        this.records.push({
          id: `${source.id}:${index}`,
          sourceId: source.id,
          index,
          edits: {},
          removed: false,
          reviewed: false,
          rejected: new Set(),
          issues: [],
          fixes: [],
          duplicates: [],
          confidence: 'No Match',
          groupId: '',
          duplicateCount: 0,
          score: 100
        })
      );
    }
    await this.scan(callback);
    return errors;
  }

  private analyze(record: RecordState) {
    const source = this.source(record),
      values = this.mapped(record),
      raw = this.raw(record);
    const issues: ReviewIssue[] = [],
      fixes: Fix[] = [];
    const issue = (
      field: string,
      message: string,
      severity: ReviewIssue['severity'] = 'warning',
      manual = true,
      kind: ReviewIssue['kind'] = 'malformed'
    ) => issues.push({ field, message, severity, manual, kind,
      deduction: kind === 'mapping' || kind === 'formatting' ? 0 :
        severity === 'error' ? this.rules.errorPenalty : this.rules.warningPenalty });
    const propose = (
      field: Field,
      proposed: string,
      reason: string,
      automatic = true
    ) => {
      const column = source.mapping[field];
      if (
        !column ||
        typeof raw[column] !== 'string' ||
        sensitive(column) ||
        [source.mapping.card, source.mapping.cvv].includes(column) ||
        field === 'card' ||
        field === 'cvv'
      )
        return;
      const original = raw[column] as string;
      if (original !== proposed)
        fixes.push({
          field: column,
          original,
          proposed,
          reason,
          confidence: automatic ? 'High' : 'Possible',
          automatic,
          approvalRequired: !automatic
        });
    };
    if (!source.mappingConfirmed && (this.conflictIndex.get(source.id) || []).some(field => !source.mapping[field]))
      issue('Column mapping', 'Multiple columns match a profile field. Confirm the source mapping before scoring.', 'warning', true, 'mapping');
    for (const column of this.identifierIndex.get(source.id) || []) {
      if ( /^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(text(raw[column])))
        issue(column, 'Identifier uses scientific notation. Reimport the exact identifier as text from its original source.', 'error');
    }
    for (const field of source.required || this.rules.required) {
      if (!source.mapping[field])
        issue(
          REVIEW_FIELDS[field],
          source.mappingConfirmed ? 'Required column is absent from this template.' : 'Required column mapping is unresolved. Confirm the source mapping before scoring.',
          source.mappingConfirmed ? 'error' : 'warning', true, source.mappingConfirmed ? 'empty' : 'mapping'
        );
      else if (!clean(values[field] || ''))
        issue(source.mapping[field]!, 'Required value is empty.', 'error', true, 'empty');
    }
    for (const [field, column] of Object.entries(source.mapping) as [
      Field,
      string
    ][]) {
      const value = values[field] || '';
      if (field === 'card' || field === 'cvv' || sensitive(column)) continue;
      if (typeof raw[column] === 'string')
        propose(
          field,
          clean(value),
          'Remove accidental outer whitespace and invisible spacing'
        );
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/.test(value))
        issue(
          column,
          'Control character or broken encoding requires manual correction.'
        );
      if (typeof raw[column] === 'object' && raw[column] !== null)
        issue(
          column,
          'Structured or formula cell retained unchanged; verify its result.'
        );
      if (
        /^[\s]*[=+@-]/.test(value) &&
        !['phone', 'billingPhone'].includes(field)
      )
        issue(
          column,
          'Spreadsheet formula prefix retained for original-format compatibility; verify before opening in a spreadsheet.'
        );
    }
    const email = clean(values.email || '');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      issue(
        source.mapping.email!,
        'Invalid email syntax; supply a real email address.',
        'error'
      );
    else if (email) {
      const at = email.lastIndexOf('@');
      propose(
        'email',
        email.slice(0, at) + '@' + email.slice(at + 1).toLowerCase(),
        'Normalize the email domain; preserve the mailbox'
      );
    }
    for (const field of ['phone', 'billingPhone'] as const) {
      const phone = clean(values[field] || ''),
        digits = normalizedPhone(phone);
      if (
        phone &&
        !/^\d{10}$/.test(digits) &&
        !/^\+\d[\d ()-]{6,}$/.test(phone)
      )
        issue(
          source.mapping[field]!,
          'Phone format requires review; digits are never guessed.',
          field === 'phone' ? 'error' : 'warning'
        );
      if (/^\d{10}$/.test(digits) && !phone.startsWith('+'))
        propose(
          field,
          phone.replace(/\D/g, '').length === 11 ? '1 ' + formatPhoneNumber(phone) : formatPhoneNumber(phone),
          'Standardize phone punctuation without changing digits'
        );
    }
    for (const prefix of ['', 'billing'] as const) {
      const streetField = prefix ? 'billingAddress1' : 'address1',
        unitField = prefix ? 'billingAddress2' : 'address2';
      const stateField = prefix ? 'billingState' : 'state',
        zipField = prefix ? 'billingZip' : 'zip',
        countryField = prefix ? 'billingCountry' : 'country';
      const country = clean(values[countryField] || 'US').toUpperCase();
      if (
        values[streetField] &&
        ['US', 'USA', 'UNITED STATES'].includes(country)
      ) {
        const address = formatAddress(
          values[streetField]!,
          values[unitField] || '',
          {
            standardizeStreetSuffix: true,
            normalizeCapitalization: false,
            formatUnitInfo: true,
            moveUnitToLine2: false
          }
        );
        propose(
          streetField,
          address.formattedAddress1,
          'Use recognized street abbreviations without changing delivery information'
        );
        propose(
          unitField,
          address.formattedAddress2,
          'Standardize existing unit designation'
        );
        const unitMatches =
          `${values[streetField]} ${values[unitField] || ''}`.match(
            /\b(?:Apt|Ste|Suite|Floor|Fl|Unit|Room|Rm)\.?\s+[\w-]+/gi
          ) || [];
        if (unitMatches.length > 1)
          issue(
            source.mapping[streetField]!,
            'Multiple secondary units found. Confirm the actual apartment, suite, or floor.'
          );
        const state = clean(values[stateField] || '');
        if (state) {
          if (US_STATES.includes(state.toUpperCase()))
            propose(
              stateField,
              state.toUpperCase(),
              'Normalize a recognized state abbreviation'
            );
          else
            issue(
              source.mapping[stateField]!,
              'Unrecognized US state; confirm the intended state.',
              (source.required || this.rules.required).includes(stateField) ? 'error' : 'warning'
            );
        }
        const zip = clean(values[zipField] || '');
        if (/^\d{9}$/.test(zip))
          propose(
            zipField,
            `${zip.slice(0, 5)}-${zip.slice(5)}`,
            'Format an existing ZIP+4 without changing digits'
          );
        else if (zip && !/^\d{5}(-\d{4})?$/.test(zip))
          issue(
            source.mapping[zipField]!,
            'Invalid US ZIP. Leading zeros or missing digits require manual confirmation.',
            'error'
          );
      }
    }
    for (const field of [
      'firstName',
      'lastName',
      'fullName',
      'billingName'
    ] as const)
      if (values[field])
        propose(
          field,
          normalizeName(clean(values[field]!)),
          'Normalize name capitalization; verify preferred spelling',
          this.rules.normalizeNames
        );
    if (
      ['true', '1', 'yes'].includes(
        clean(values.sameBilling || '').toLowerCase()
      )
    ) {
      for (const [shipping, billing] of [
        ['address1', 'billingAddress1'],
        ['address2', 'billingAddress2'],
        ['city', 'billingCity'],
        ['state', 'billingState'],
        ['zip', 'billingZip']
      ] as const) {
        if (
          values[billing] &&
          clean(values[shipping] || '').toLowerCase() !==
            clean(values[billing]!).toLowerCase()
        )
          issue(
            source.mapping[billing]!,
            'Billing differs while Same Billing/Shipping is enabled. Confirm which address is correct.'
          );
      }
    }
    // One final proposal per column, keeping whitespace corrections in later proposals.
    record.fixes = [
      ...new Map(fixes.map((fix) => [fix.field, fix])).values()
    ].filter(
      (fix) =>
        !record.rejected.has(`${fix.field}:${fix.original}:${fix.proposed}`)
    );
    for (const fix of record.fixes)
      issue(fix.field, fix.reason, 'warning', fix.approvalRequired, 'formatting');
    record.issues = issues;
    record.score = Math.max(
      0,
      Math.min(
        100,
        100 -
          issues.reduce((sum, item) => sum + (item.deduction || 0), 0)
      )
    );
  }

  async scan(callback?: ProgressCallback) {
    const active = this.records.filter((record) => !record.removed);
    const indices = new Map<string, RecordState[]>(),
      exact = new Map<string, RecordState[]>();
    const tokenCache = new Map<string, string>();
    const parents = new Map<string, string>(
      active.map((record) => [record.id, record.id])
    );
    const root = (id: string): string => {
      let parent = parents.get(id)!;
      while (parent !== parents.get(parent)) parent = parents.get(parent)!;
      parents.set(id, parent);
      return parent;
    };
    const join = (a: string, b: string) => parents.set(root(b), root(a));
    for (const [index, record] of active.entries()) {
      if (record.classification) record.reviewed = false;
      record.duplicates = [];
      record.sharedKeys = [];
      record.classification = undefined;
      record.confidence = 'No Match';
      record.groupId = '';
      record.duplicateCount = 0;
      this.analyze(record);
      const value = this.mapped(record),
        raw = this.raw(record);
      const exactKey = await this.token(
        JSON.stringify(
          Object.keys(raw)
            .sort()
            .map((column) => [column, raw[column]])
        )
      );
      const exactGroup = exact.get(exactKey) || [];
      exactGroup.push(record);
      exact.set(exactKey, exactGroup);
      let card = clean(value.card || '').replace(/[\s-]/g, '');
      if (card) {
        if (!tokenCache.has(card)) tokenCache.set(card, await this.token(card));
        card = tokenCache.get(card)!;
      }
      const fields: Partial<Record<Field, string>> = {
        profileName: clean(value.profileName || '').toLowerCase(),
        email: normalizedEmail(value.email || ''),
        phone: normalizedPhone(value.phone || ''),
        address1: addressKey(
          value.address1 || '',
          value.address2 || '',
          value.city || '',
          value.state || '',
          value.zip || '',
          value.country || ''
        ),
        billingAddress1: addressKey(
          value.billingAddress1 || '',
          value.billingAddress2 || '',
          value.billingCity || '',
          value.billingState || '',
          value.billingZip || '',
          value.billingCountry || ''
        ),
        card
      };
      for (const [field, key] of Object.entries(fields)) {
        if (!key) continue;
        const indexKey = `${field}:${key}`,
          group = indices.get(indexKey) || [];
        group.push(record);
        indices.set(indexKey, group);
      }
      await this.progress(
        'Scanning profiles',
        index + 1,
        active.length,
        callback
      );
    }
    for (const [key, records] of indices)
      if (records.length > 1) {
        const field = key.slice(0, key.indexOf(':')) as Field;
        const sharedToken = await this.token(key);
        for (const record of records) {
          record.duplicates.push(field);
          record.sharedKeys!.push(sharedToken);
          join(records[0].id, record.id);
        }
      }
    for (const records of exact.values())
      if (records.length > 1)
        for (const record of records) {
          record.confidence = 'Exact Match';
          join(records[0].id, record.id);
        }
    const groups = new Map<string, number>();
    for (const record of active) {
      const group = root(record.id);
      groups.set(group, (groups.get(group) || 0) + 1);
    }
    for (const record of active) {
      const group = root(record.id),
        count = groups.get(group)!;
      record.groupId = count > 1 ? group : '';
      record.duplicateCount = count - 1;
      if (record.confidence !== 'Exact Match')
        record.confidence =
          record.duplicates.filter(
            (field) => field !== 'card' && field !== 'profileName'
          ).length >= 2
            ? 'High Confidence Match'
            : record.duplicates.length
              ? 'Possible Match'
              : 'No Match';
      const decisions = record.sharedKeys!.map(key => this.decisions.get(key));
      record.classification = decisions.find(Boolean);
      if (decisions.length && decisions.every(value => value === 'Intentional Shared Information' || value === 'Reviewed / Ignore Warning')) record.reviewed = true;
    }
    this.check();
    callback?.({
      phase: 'Review complete',
      done: active.length,
      total: active.length
    });
  }

  private displayValues(
    record: RecordState,
    original = false
  ): Partial<Record<Field, string>> {
    const values = this.mapped(record, original);
    const mapping = this.source(record).mapping;
    for (const field of Object.keys(values) as Field[]) {
      const column = mapping[field] || '';
      const cvv =
        field === 'cvv' ||
        column === mapping.cvv ||
        /cvv|cvc|security.?code/i.test(column);
      const card =
        field === 'card' ||
        column === mapping.card ||
        /card.?number|cc.?number|^pan$/i.test(column);
      values[field] = cvv
        ? values[field]
          ? '•••'
          : ''
        : card
          ? values[field]
            ? `••••${values[field]!.replace(/\D/g, '').slice(-4) || 'saved'}`
            : ''
          : sensitive(column)
            ? values[field]
              ? '••••'
              : ''
            : mask(values[field]!);
    }
    if (!values.firstName && values.fullName)
      values.firstName = values.fullName.split(' ')[0];
    if (!values.lastName && values.fullName)
      values.lastName = values.fullName.split(' ').slice(1).join(' ');
    return values;
  }
  private project(record: RecordState): ReviewRow {
    const mappedValues = this.mapped(record);
    const error = record.issues.some((issue) => issue.severity === 'error');
    const status = error
      ? 'Invalid'
      : record.confidence !== 'No Match' && !record.reviewed
        ? 'Duplicate'
        : record.issues.length && !record.reviewed
          ? 'Needs Review'
          : Object.keys(record.edits).length
            ? 'Fixed'
            : 'Good';
    return {
      id: record.id,
      sourceId: record.sourceId,
      source: this.source(record).name,
      template: detectTemplate(this.source(record).columns),
      classification: record.classification,
      row: record.index + 1,
      values: this.displayValues(record),
      original: this.displayValues(record, true),
      status,
      score: record.score,
      scorePending: record.issues.some(issue => issue.kind === 'mapping'),
      fieldStates: Object.fromEntries(Object.keys(REVIEW_FIELDS).map(name => {
        const field = name as Field, column = this.source(record).mapping[field];
        const state = !column ? ((this.source(record).required || this.rules.required).includes(field) && !this.source(record).mappingConfirmed ? 'unresolved' : 'absent')
          : !clean(mappedValues[field] || '') ? 'empty'
          : record.issues.some(issue => issue.field === column && issue.kind === 'malformed') ? 'malformed' : 'valid';
        return [field, state];
      })),
      issues: record.issues,
      fixes: record.fixes.map((fix) => ({
        ...fix,
        original: mask(fix.original),
        proposed: mask(fix.proposed)
      })),
      changed: Object.keys(record.edits).length,
      duplicateFields: record.duplicates,
      confidence: record.confidence,
      groupId: record.groupId,
      duplicateCount: record.duplicateCount,
      reviewed: record.reviewed,
      removed: record.removed
    };
  }
  query(query: Query = {}): QueryResult {
    const search = (query.search || '').toLowerCase();
    const selected = query.ids ? new Set(query.ids) : null;
    let rows = this.records
      .filter(
        (record) =>
          !record.removed &&
          (!selected || selected.has(record.id)) &&
          (!query.sourceId || record.sourceId === query.sourceId) &&
          (!query.groupId || record.groupId === query.groupId) &&
          (!query.duplicateField || record.duplicates.includes(query.duplicateField))
      )
      .filter((record) => {
        if (!search) return true;
        const source = this.source(record);
        const safeFields = Object.entries(this.raw(record))
          .filter(
            ([column]) =>
              !sensitive(column) &&
              ![source.mapping.card, source.mapping.cvv].includes(column)
          )
          .map(([, value]) => mask(text(value)));
        return [
          ...safeFields,
          source.name,
          ...record.issues.map((issue) => issue.message),
          this.displayValues(record).card || ''
        ]
          .join(' ')
          .toLowerCase()
          .includes(search);
      })
      .map((record) => this.project(record));
    rows = rows.filter((row) => {
      switch (query.filter) {
        case 'valid':
          return !row.scorePending && !row.issues.some((issue) => issue.severity === 'error');
        case 'attention':
          return row.issues.some(issue => issue.severity === 'error' || issue.kind === 'mapping' || issue.manual && !row.reviewed) || Boolean(row.groupId && !row.reviewed);
        case 'duplicates':
          return Boolean(row.groupId);
        case 'review':
          return ['Needs Review', 'Duplicate', 'Invalid'].includes(row.status);
        case 'exact':
          return row.confidence === 'Exact Match';
        case 'potential':
          return ['Possible Match', 'High Confidence Match'].includes(
            row.confidence
          );
        case 'invalid':
          return row.status === 'Invalid';
        case 'fixed':
          return row.changed > 0;
        case 'unchanged':
          return row.changed === 0;
        default:
          return true;
      }
    });
    const direction = query.descending ? -1 : 1;
    rows.sort(
      (a, b) =>
        direction *
        (query.sort === 'priority'
          ? this.priority(a) - this.priority(b)
          : query.sort === 'source' ? a.source.localeCompare(b.source)
          : query.sort === 'template' ? a.template.localeCompare(b.template)
          : query.sort === 'issues' ? a.issues.length - b.issues.length
          : query.sort === 'groups'
          ? (a.groupId || '~').localeCompare(b.groupId || '~')
          : query.sort === 'duplicates'
            ? a.duplicateCount - b.duplicateCount
            : query.sort === 'score'
              ? a.score - b.score
              : query.sort === 'status'
                ? a.status.localeCompare(b.status)
                : (
                    a.values[query.sort as Field] ||
                    a.values.profileName ||
                    ''
                  ).localeCompare(
                    b.values[query.sort as Field] || b.values.profileName || '',
                    undefined,
                    { numeric: true }
                  ))
    );
    const size = Math.max(1, query.size || 50),
      start = Math.max(0, query.page || 0) * size;
    return {
      rows: rows.slice(start, start + size),
      count: rows.length,
      ids: rows.map((row) => row.id)
    };
  }
  info(): SessionInfo {
    const rows = this.records
      .filter((record) => !record.removed)
      .map((record) => this.project(record));
    const automaticallyChanged = new Set(
      this.history
        .filter((change) => change.automatic)
        .map((change) => change.recordId)
    );
    return {
      sources: this.sources.map(
        ({ id, name, format, columns, mapping, count, warnings }) => ({
          id,
          name,
          mappingConfirmed: this.sourceIndex.get(id)?.mappingConfirmed,
          required: this.sourceIndex.get(id)?.required,
          format,
          template: detectTemplate(columns),
          columns,
          mapping,
          count,
          warnings: [...warnings, ...(!this.sourceIndex.get(id)?.mappingConfirmed && (this.conflictIndex.get(id)?.length || 0) ? ['Ambiguous field matches: confirm the source column mapping.'] : [])]
        })
      ),
      rules: this.rules,
      history: this.history,
      summary: {
        total: rows.length,
        valid: rows.filter(
          (row) => row.status === 'Good' || row.status === 'Fixed'
        ).length,
        review: rows.filter((row) =>
          ['Needs Review', 'Duplicate'].includes(row.status)
        ).length,
        exact: rows.filter((row) => row.confidence === 'Exact Match').length,
        potential: rows.filter((row) =>
          ['Possible Match', 'High Confidence Match'].includes(row.confidence)
        ).length,
        errors: rows.filter((row) => row.status === 'Invalid').length,
        fixed: rows.filter(
          (row) => row.changed > 0 && automaticallyChanged.has(row.id)
        ).length,
        ready: rows.filter(
          (row) => !row.scorePending && !row.issues.some((issue) => issue.severity === 'error')
        ).length,
        removed: this.records.filter((record) => record.removed).length,
        changes: this.history.length
      }
    };
  }
  private apply(
    record: RecordState,
    column: string,
    value: unknown,
    reason: string,
    automatic: boolean
  ) {
    const raw = this.raw(record),
      source = this.source(record);
    if (!source.columns.includes(column))
      throw new Error('Column does not belong to this source.');
    if (
      sensitive(column) ||
      [source.mapping.card, source.mapping.cvv].includes(column) ||
      /(?:\d[ -]?){12,19}/.test(text(raw[column]))
    )
      throw new Error(
        'Payment details and secrets cannot be edited or recorded in review history.'
      );
    if (typeof raw[column] === 'object' && raw[column] !== null)
      throw new Error(
        'Structured or formula fields must be edited in the original application.'
      );
    if (isIdentifierColumn(column, source.mapping)) value = String(value);
    else if (typeof raw[column] === 'number') {
      const numeric = Number(value);
      if (!Number.isFinite(numeric))
        throw new Error('This field requires a number.');
      value = numeric;
    }
    if (typeof raw[column] === 'boolean') {
      if (!['true', 'false'].includes(String(value).toLowerCase()))
        throw new Error('This field requires true or false.');
      value = String(value).toLowerCase() === 'true';
    }
    if (Object.is(raw[column], value)) return;
    this.history.push({
      id: `change-${++this.sequence}`,
      recordId: record.id,
      field: column,
      original: mask(text(raw[column])),
      updated: mask(text(value)),
      reason,
      timestamp: new Date().toISOString(),
      automatic
    });
    if (Object.is(source.rows[record.index][column], value))
      delete record.edits[column];
    else
      Object.defineProperty(record.edits, column, {
        value,
        writable: true,
        enumerable: true,
        configurable: true
      });
    record.reviewed = false;
  }
  async fix(ids?: string[], callback?: ProgressCallback) {
    const selected = ids ? new Set(ids) : null;
    const targets = this.records.filter(
      (record) => !record.removed && (!selected || selected.has(record.id))
    );
    const backup = targets.map((record) => ({
        record,
        edits: { ...record.edits },
        reviewed: record.reviewed
      })),
      historyLength = this.history.length;
    try {
      for (const [index, record] of targets.entries()) {
        this.analyze(record);
        if (record.issues.some(issue => issue.kind === 'mapping')) {
          await this.progress('Awaiting mapping confirmation', index + 1, targets.length, callback);
          continue;
        }
        for (const fix of record.fixes.filter((fix) => fix.automatic))
          this.apply(record, fix.field, fix.proposed, fix.reason, true);
        await this.progress(
          'Applying safe corrections',
          index + 1,
          targets.length,
          callback
        );
      }
      await this.scan(callback);
      const changed = backup.filter(item => JSON.stringify(item.edits) !== JSON.stringify(item.record.edits)).length;
      return { processed: targets.length, fixed: changed, unchanged: targets.length - changed,
        review: targets.filter(record => ['Invalid', 'Needs Review', 'Duplicate'].includes(this.project(record).status)).length };
    } catch (error) {
      for (const item of backup) {
        item.record.edits = item.edits;
        item.record.reviewed = item.reviewed;
      }
      this.history.length = historyLength;
      this.cancelled = false;
      await this.scan();
      throw error;
    }
  }
  async mapping(
    sourceId: string,
    mapping: Mapping,
    callback?: ProgressCallback,
    required?: Field[]
  ) {
    const source = this.sourceIndex.get(sourceId)!;
    if (
      !source ||
      Object.values(mapping).some((column) => !source.columns.includes(column!))
    )
      throw new Error('Invalid source mapping.');
    if (required && required.some(field => !(field in REVIEW_FIELDS))) throw new Error('Unknown required field.');
    source.required = required ? [...new Set(required)] : source.required;
    source.mappingConfirmed = true;
    source.mapping = { ...mapping, ...Object.fromEntries(['card', 'cvv'].filter(field => source.mapping[field as Field]).map(field => [field, source.mapping[field as Field]])) };
    normalizeIdentifierRows(source);
    this.identifierIndex.set(source.id, source.columns.filter(column => isIdentifierColumn(column, source.mapping)));
    await this.scan(callback);
  }
  async edit(id: string, field: string, value: string) {
    const record = this.records.find((record) => record.id === id);
    if (!record) throw new Error('Profile no longer exists.');
    this.apply(record, field, value, 'User approved correction', false);
    await this.scan();
  }
  reject(id: string, field: string) {
    const record = this.records.find((record) => record.id === id);
    const fix = record?.fixes.find((fix) => fix.field === field);
    if (record && fix) {
      record.rejected.add(`${fix.field}:${fix.original}:${fix.proposed}`);
      this.analyze(record);

    }
  }
  async undo(ids?: string[], changeId?: string) {
    const selected = ids ? new Set(ids) : null;
    if (changeId) {
      const change = this.history.find((item) => item.id === changeId);
      if (!change) return;
      const record = this.records.find(
        (record) => record.id === change.recordId
      )!;
      if (change.field === '[classification]') {
        const value = change.original === 'Unclassified' ? undefined : change.original as DuplicateClassification;
        for (const key of record.sharedKeys || []) {
          if (value) this.decisions.set(key, value); else this.decisions.delete(key);
        }
        record.classification = value;
        record.reviewed = value === 'Intentional Shared Information' || value === 'Reviewed / Ignore Warning';
        await this.scan();
        return;
      }
      if (change.field === '[record]') {
        const removed = ['Merged','Deleted','Excluded'].includes(change.original);
        this.history.push({
          id: `change-${++this.sequence}`,
          recordId: record.id,
          field: '[record]',
          original: record.removed ? 'Excluded' : 'Included',
          updated: removed ? 'Excluded' : 'Restored',
          reason: 'Undo record change',
          timestamp: new Date().toISOString(),
          automatic: false
        });
        record.removed = removed;
        await this.scan();
        return;
      }
      // Revert this field to its value immediately before the selected change.
      this.apply(
        record,
        change.field,
        change.original,
        'Undo approved change',
        false
      );
    } else
      for (const record of this.records)
        if (!selected || selected.has(record.id)) {
          for (const column of Object.keys(record.edits))
            this.apply(
              record,
              column,
              this.source(record).rows[record.index][column],
              'Revert to imported value',
              false
            );
          if (record.removed)
            this.history.push({
              id: `change-${++this.sequence}`,
              recordId: record.id,
              field: '[record]',
              original: 'Excluded',
              updated: 'Restored',
              reason: 'Undo record removal',
              timestamp: new Date().toISOString(),
              automatic: false
            });
          for (const key of record.sharedKeys || []) this.decisions.delete(key);
          record.classification = undefined;
          record.removed = false;
          record.reviewed = false;
          record.rejected.clear();
        }
    await this.scan();
  }
  async deleteRecords(ids: string[]) {
    const selected = new Set(ids);
    const targets = this.records.filter(record => selected.has(record.id) && !record.removed);
    const historyLength = this.history.length;
    try {
      for (const record of targets) {
        record.removed = true;
        this.history.push({id:`change-${++this.sequence}`, recordId:record.id, field:'[record]', original:'Included', updated:'Deleted', reason:'User confirmed profile deletion', timestamp:new Date().toISOString(), automatic:false});
      }
      await this.scan();
      return targets.length;
    } catch (error) {
      for (const record of targets) record.removed = false;
      this.history.length = historyLength;
      this.cancelled = false;
      await this.scan();
      throw error;
    }
  }
  async restoreRecords(ids: string[]) {
    const selected = new Set(ids);
    for (const record of this.records) if (selected.has(record.id) && record.removed) {
      record.removed = false;
      this.history.push({id:`change-${++this.sequence}`, recordId:record.id, field:'[record]', original:'Excluded', updated:'Restored', reason:'Undo profile deletion', timestamp:new Date().toISOString(), automatic:false});
    }
    await this.scan();
  }
  clear() {
    this.sources = [];
    this.records = [];
    this.history = [];
    this.sourceIndex.clear();
    this.identifierIndex.clear();
    this.conflictIndex.clear();
    this.decisions.clear();
    this.rules = structuredClone(DEFAULT_RULES);
    this.cancelled = false;
    this.salt = Array.from(crypto.getRandomValues(new Uint8Array(16))).join(',');
  }
  mark(ids: string[], reviewed: boolean) {
    const selected = new Set(ids);
    for (const record of this.records)
      if (selected.has(record.id)) record.reviewed = reviewed;
  }
  private priority(row: ReviewRow): number {
    if (row.issues.some(issue => issue.kind === 'empty')) return 0;
    if (row.issues.some(issue => issue.kind === 'mapping' || issue.severity === 'error')) return 1;
    if (row.issues.some(issue => /formula|encoding|structured/i.test(issue.message))) return 2;
    if (row.issues.some(issue => /differs|secondary units/i.test(issue.message))) return 3;
    if (row.groupId && !row.reviewed) return 4;
    if (row.fixes.length) return 5;
    return 6;
  }
  classify(ids: string[], classification: DuplicateClassification) {
    if (!['Exact Duplicate', 'Possible Duplicate', 'Intentional Shared Information', 'Reviewed / Ignore Warning'].includes(classification)) throw new Error('Unknown duplicate classification.');
    const selected = new Set(ids);
    for (const record of this.records) if (selected.has(record.id)) {
      if (record.classification !== classification) this.history.push({id:`change-${++this.sequence}`, recordId:record.id, field:'[classification]', original:record.classification || 'Unclassified', updated:classification, reason:'User classified shared information', timestamp:new Date().toISOString(), automatic:false});
      record.classification = classification;
      record.reviewed = ['Intentional Shared Information', 'Reviewed / Ignore Warning'].includes(classification);
      for (const key of record.sharedKeys || []) this.decisions.set(key, classification);
    }
  }
  exportCheck(scope: 'all' | 'selected' | 'valid' = 'all', ids: string[] = []): ExportCheck {
    const selected = new Set(ids);
    const records = this.records.filter(record => !record.removed && (scope === 'all' || scope === 'selected' && selected.has(record.id) || scope === 'valid' && !record.issues.some(issue => issue.severity === 'error' || issue.kind === 'mapping')));
    const blockers: string[] = [];
    if (!records.length) blockers.push('No profiles match this export scope.');
    const unresolved = records.filter(record => record.issues.some(issue => issue.kind === 'mapping')).length;
    const invalid = records.filter(record => record.issues.some(issue => issue.severity === 'error')).length;
    if (unresolved) blockers.push(`${unresolved} profiles require mapping confirmation.`);
    if (invalid) blockers.push(`${invalid} profiles have missing or invalid required information.`);
    for (const source of this.sources) {
      const count = this.records.filter(record => record.sourceId === source.id).length;
      if (count !== source.count) blockers.push('Source record accounting failed.');
      if (source.json === undefined && !source.workbook && source.columns.some(column => /^[\s]*[=+@\-\t\r]/.test(column))) blockers.push('A delimited header resembles a spreadsheet formula. Rename it in the original file.');
      if (Object.values(source.mapping).some(column => !source.columns.includes(column!))) blockers.push('A mapped header is missing.');
    }
    return { ready: !blockers.length, records: records.length, blockers };
  }
  async merge(ids: string[]) {
    const selected = new Set(ids);
    const targets = this.records.filter(
      (record) => selected.has(record.id) && !record.removed
    );
    if (targets.length < 2)
      throw new Error('Select at least two duplicate records.');
    const first = targets[0],
      firstValues = this.mapped(first);
    for (const record of targets.slice(1)) {
      const values = this.mapped(record);
      if (!first.groupId || record.groupId !== first.groupId)
        throw new Error('Select records from the same duplicate group.');
      const signature = (record: RecordState) => {
        const raw = this.raw(record);
        return JSON.stringify(
          Object.keys(raw)
            .sort()
            .map((column) => [column, raw[column]])
        );
      };
      if (signature(record) !== signature(first))
        throw new Error(
          'Merge is allowed only for identical records. Compare and resolve differing fields first; shared household data alone is not enough.'
        );
      if (
        this.source(record).json !== undefined &&
        this.source(record).locations[record.index].length === 0
      )
        throw new Error(
          'Keep single-object JSON profiles; removing them would break the original object schema.'
        );
      if (firstValues.card !== values.card)
        throw new Error('Payment identifiers differ. Keep both profiles.');
    }
    for (const record of targets.slice(1)) {
      record.removed = true;
      this.history.push({
        id: `change-${++this.sequence}`,
        recordId: record.id,
        field: '[record]',
        original: 'Included',
        updated: 'Merged',
        reason: `User confirmed duplicate merge into ${first.id}`,
        timestamp: new Date().toISOString(),
        automatic: false
      });
    }
    await this.scan();
  }
  async export(
    scope: 'all' | 'selected' | 'valid',
    ids: string[] = [],
    zip = false,
    callback?: ProgressCallback
  ) {
    const selected = new Set(ids),
      outputs: { name: string; bytes: Uint8Array }[] = [];
    const included = (record: RecordState) =>
      !record.removed &&
      (scope === 'all' || scope === 'selected'
        ? scope === 'all' || selected.has(record.id)
        : !record.issues.some((issue) => issue.severity === 'error' || issue.kind === 'mapping'));
    if (!this.records.some(included))
      throw new Error('No profiles match this export scope.');
    const completedBooks = new Set<Uint8Array>();
    for (const [index, source] of this.sources.entries()) {
      this.check();
      if (source.workbook && completedBooks.has(source.bytes)) continue;
      const recordsFor = (item: SourceDocument) =>
        this.records
          .filter((record) => record.sourceId === item.id)
          .map((record) => ({
            index: record.index,
            edits: record.edits,
            removed: !included(record)
          }));
      const sourceRecords = recordsFor(source);
      if (source.json !== undefined && source.locations.some(location => !location.length) && sourceRecords.every(record => record.removed)) continue;
      const siblings = source.workbook
        ? this.sources
            .filter((item) => item !== source && item.bytes === source.bytes)
            .map((item) => ({ source: item, records: recordsFor(item) }))
        : [];
      if (
        scope !== 'all' &&
        sourceRecords.every((record) => record.removed) &&
        siblings.every((item) => item.records.every((record) => record.removed))
      )
        continue;
      const bytes = await serializeSource(source, sourceRecords, siblings);
      // Parse the actual output before releasing it. Validate all source headers and record counts.
      const expectedTotal = [sourceRecords, ...siblings.map(group => group.records)].flat().filter(record => !record.removed).length;
      const parsed = expectedTotal ? await parseSource(source.sheet ? 'check.xlsx' : source.name, bytes, 'verify') : [];
      for (const group of [{ source, records: sourceRecords }, ...siblings]) {
        const roundTrip = parsed.find(item => group.source.sheet ? item.sheet === group.source.sheet : true);
        const expected = group.records.filter(record => !record.removed).length;
        if (!roundTrip && !expected) continue;
        const requiredColumns = group.source.json === undefined ? group.source.columns : [...new Set(group.records.filter(record => !record.removed).flatMap(record => Object.keys(group.source.rows[record.index])))];
        if (!roundTrip || roundTrip.count !== expected || requiredColumns.some(column => !roundTrip.columns.includes(column))) throw new Error('Export compatibility check failed: original headers or record counts changed.');
        const active = group.records.filter(record => !record.removed);
        for (const [rowIndex, record] of active.entries()) {
          const current = {...group.source.rows[record.index], ...record.edits};
          for (const column of Object.keys(current)) {
            const original = text(current[column]), actual = text(roundTrip.rows[rowIndex][column]);
            const formulaEscape = !group.source.workbook && group.source.json === undefined && /^[\s]*[=+@\-\t\r]/.test(original) && actual === "'" + original;
            if (actual !== original && !formulaEscape) throw new Error('Export compatibility check failed: a field value changed unexpectedly.');
          }
          await this.progress('Verifying exported fields', rowIndex + 1, active.length, callback);
        }
      }
      const name = source.sheet
        ? source.name.slice(0, source.name.lastIndexOf(' · '))
        : source.name;
      outputs.push({ name: name.replace(/(\.[^.]+)$/, '_reviewed$1'), bytes });
      if (source.workbook) completedBooks.add(source.bytes);
      await this.progress(
        'Preparing original-format exports',
        index + 1,
        this.sources.length,
        callback
      );
    }
    const result = zip
      ? [
          {
            name: 'HabibiCart_Reviewed.zip',
            bytes: await zipOutputs(outputs)
          }
        ]
      : outputs;
    this.check();
    return result;
  }
}
