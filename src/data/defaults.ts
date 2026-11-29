import type { Group } from '../types';

export function createPersonalGroup(): Group {
  return {
    id: 'group-personal',
    name: 'Personal',
    color: '#10b981',
    description: 'Personal profiles',
    createdAt: new Date().toISOString()
  };
}
