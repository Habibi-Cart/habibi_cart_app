import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReadFlags, updateReadFlags, displayedReadFlag } from '../src/utils/email-read-flags';

test('local message status defaults to the provider and supports read/unread toggles',()=>{
  assert.equal(displayedReadFlag([], 'a', false),false);
  assert.equal(displayedReadFlag([], 'a', true),true);
  const read=updateReadFlags([], 'a', true);
  assert.equal(displayedReadFlag(read,'a',false),true);
  const unread=updateReadFlags(read,'a',false);
  assert.deepEqual(unread,[['a',false]]);
  assert.deepEqual(read,[['a',true]]);
  assert.equal(displayedReadFlag(unread,'b',true),true);
});
test('invalid local preferences are discarded and the history stays bounded',()=>{
  assert.deepEqual(parseReadFlags({bad:true}),[]);
  assert.deepEqual(parseReadFlags([['a',true],['b','false'],['',true],['c',false,0],['z'.repeat(1025),true]]),[['a',true]]);
  const many=Array.from({length:600},(_,i)=>['fixture-'+i,true]);
  assert.equal(parseReadFlags(many).length,500);
  assert.deepEqual(parseReadFlags(many)[0],['fixture-100',true]);
});
