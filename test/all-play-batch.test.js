import test from 'node:test';
import assert from 'node:assert/strict';
import {allPlayRecord,allPlayRecords} from '../src/all-play.js';
test('shared all-play calculations match individual calculations including ties and duplicate owners',()=>{
 const scores=[];
 for(let league=0;league<5;league++)for(let week=1;week<=8;week++)for(let roster=1;roster<=12;roster++)scores.push({league_id:String(league),week,roster_id:roster,manager_id:String(roster%7),points:(roster*week+league)%13});
 scores.push({...scores[0],points:99});
 const combined=allPlayRecords(scores);
 for(let id=0;id<7;id++)assert.deepEqual(combined.get(String(id))||allPlayRecord(null,[]),allPlayRecord(String(id),scores));
});
