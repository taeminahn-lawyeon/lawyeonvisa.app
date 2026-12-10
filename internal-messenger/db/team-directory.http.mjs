import test from 'node:test';
import assert from 'node:assert/strict';
import {teamDirectoryRequest} from '../edge/team-directory.mjs';

test('team directory API validates self-only saves and heartbeat fields before database access', async()=>{
  const calls=[];
  const client={async query(sql,params){calls.push({sql,params});return {rows:[{result:{revision:2},people:[{id:'A'}]}]};}};
  const post=body=>teamDirectoryRequest(client,'POST',null,body);
  const base={action:'save',title:'담당',emoji:'☕',status:'면담 중',expiry:30,away:false,revision:1};
  assert.deepEqual(await teamDirectoryRequest(client,'GET',null,null),{people:[{id:'A'}]});
  assert.deepEqual(await post(base),{revision:2});
  assert.deepEqual(calls.at(-1).params,['담당','☕','면담 중',30,false,1]);
  await post({...base,emoji:'👩‍💻'});
  await post({...base,emoji:'🇰🇷'});
  await post({action:'heartbeat',time_zone:'Asia/Seoul'});
  assert.deepEqual(calls.at(-1).params,['Asia/Seoul']);
  const n=calls.length;
  for(const bad of [{...base,staff_id:'other'},{...base,name:'replace identity'},{...base,emoji:'text'},
    {...base,emoji:'☕☕'},{...base,status:'a\nb'},{...base,expiry:-7},{...base,revision:-9},
    {action:'heartbeat',staff_id:'other'},{action:'heartbeat',time_zone:'invalid zone'}]){
    await assert.rejects(post(bad),err=>err.status===400);
  }
  assert.equal(calls.length,n);
});
