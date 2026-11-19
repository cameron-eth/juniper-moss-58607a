import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lsnBytes,nextDailyIo} from '../src/daily-io.js';
test('WAL positions parse across the 4 GB boundary',()=>{
 assert.equal(lsnBytes('0/10'),16n);
 assert.equal(lsnBytes('1B/9B004080')-lsnBytes('1A/FFFFFFFF'),0x9B004081n);
});
test('WAL is counted per UTC day and yesterday is closed out at the first sync of the new day',()=>{
 let {state,io}=nextDailyIo(null,new Date('2026-11-19T20:00:00Z'),'1B/C0000000',805*1048576);
 assert.deepEqual(io,{day:'2026-11-19',databaseWalMb:0,databaseMb:805,previous:null});
 ({state,io}=nextDailyIo(state,new Date('2026-11-19T23:00:00Z'),'1B/D0000000',810*1048576));
 assert.equal(io.databaseWalMb,256);
 ({state,io}=nextDailyIo(state,new Date('2026-11-20T00:05:00Z'),'1B/D8000000',812*1048576));
 assert.deepEqual(io,{day:'2026-11-20',databaseWalMb:0,databaseMb:812,previous:{day:'2026-11-19',databaseWalMb:384}});
 ({state,io}=nextDailyIo(state,new Date('2026-11-20T10:00:00Z'),'1B/E0000000',820*1048576));
 assert.deepEqual(io.previous,{day:'2026-11-19',databaseWalMb:384});assert.equal(io.databaseWalMb,128);
});
