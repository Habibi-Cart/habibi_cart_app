import React from 'react';
import type {Group,Profile} from '../../types';
import {isIncompleteProfile,profileNeedsAddressReview} from '../../utils/profileReadiness';
export function GroupEmblem({group,large=false}:{group?:Group;large?:boolean}){return <span className={`hc-emblem ${large?'hc-emblem-large':''}`} style={{'--group-color':group?.color||'#7c3aed'} as React.CSSProperties} aria-hidden="true">{group?.name.slice(0,2).toUpperCase()||'P'}</span>;}
export function ProfileStatusBadge({profile}:{profile:Profile}){const review=profileNeedsAddressReview(profile),incomplete=isIncompleteProfile(profile);return <span className={`hc-status ${incomplete?'hc-status-incomplete':'hc-status-active'}`} title={review?'Address review must be resolved before completing or exporting.':incomplete?'Saved as Incomplete. Review its validation reasons.':'Saved Complete. Review validation separately before export.'}>{review?'Address review':incomplete?'Incomplete':'Active'}</span>;}
