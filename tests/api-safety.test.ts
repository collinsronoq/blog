import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { pool } from '../packages/db/src/index.js';
import { publishingEnabled } from '../packages/publishing/src/index.js';

const base='http://127.0.0.1:3460', editorial='/v1/editor/publications/bmw-world';
function environment(settings:Record<string,string>) {
  const env:NodeJS.ProcessEnv={...process.env,PORT:'3460',LIVE_SOURCE_MODE:'false',LIVE_MODEL_MODE:'false'};
  delete env.HOST;delete env.APP_ENV;delete env.PUBLISHING_ENABLED;delete env.LOCAL_EDITOR_TOKEN;
  return {...env,...settings};
}
const local={APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true'};
async function withApi(settings:Record<string,string>,body:()=>Promise<void>) {
  const api:ChildProcess=spawn(process.execPath,[new URL('../apps/api/dist/index.js',import.meta.url).pathname],{env:environment(settings),stdio:'ignore'});
  try {
    const end=Date.now()+20000;
    while(true) { try{if((await fetch(base+'/health')).ok) break;}catch{} if(Date.now()>end) throw new Error('API did not start'); await new Promise(resolve=>setTimeout(resolve,100)); }
    await body();
  } finally { if(api.exitCode===null){const exited=once(api,'exit');api.kill();await exited;} }
}
async function call(path:string,{method='GET',body,key,authorization='Bearer local-editor'}:{method?:string;body?:unknown;key?:string;authorization?:string}={}) {
  const response=await fetch(base+path,{method,signal:AbortSignal.timeout(20000),headers:{authorization,...(body===undefined?{}:{'content-type':'application/json'}),...(key?{'idempotency-key':key}:{})},body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)});
  return {status:response.status,data:await response.json() as any};
}
const clear=()=>pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
const count=async(table:'workflow_run'|'source_item'|'command_key')=>(await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

describe('API safety',()=>{
  it('enables publishing only with an explicit environment and opt-in',()=>{
    const saved={APP_ENV:process.env.APP_ENV,PUBLISHING_ENABLED:process.env.PUBLISHING_ENABLED};
    const enabled=(env?:string,flag?:string)=>{
      if(env===undefined) delete process.env.APP_ENV; else process.env.APP_ENV=env;
      if(flag===undefined) delete process.env.PUBLISHING_ENABLED; else process.env.PUBLISHING_ENABLED=flag;
      return publishingEnabled();
    };
    try {
      for(const env of ['development','test','staging']) expect(enabled(env,'true')).toBe(true);
      for(const env of [undefined,'production','prod','Development']) expect(enabled(env,'true')).toBe(false);
      for(const flag of [undefined,'false','TRUE','1']) expect(enabled('development',flag)).toBe(false);
    } finally {
      for(const [name,value] of Object.entries(saved)) if(value===undefined) delete process.env[name]; else process.env[name]=value;
    }
  });
  it('grants editorial access only with a local environment and the configured token',async()=>{
    const refused:Record<string,string>[]=[{},{LOCAL_EDITOR_TOKEN:'local-editor'},{APP_ENV:'development'},{...local,APP_ENV:'prod'},{...local,APP_ENV:'staging'},{...local,APP_ENV:'production'}];
    for(const settings of refused) await withApi(settings,async()=>{expect((await call(editorial+'/stories')).status,JSON.stringify(settings)).toBe(401);});
    await withApi({...local,LOCAL_EDITOR_TOKEN:'another-token'},async()=>{
      expect((await call(editorial+'/stories')).status).toBe(401);
      expect((await call(editorial+'/stories',{authorization:'another-token'})).status).toBe(401);
      expect((await call(editorial+'/stories',{authorization:'Bearer another-token'})).status).toBe(200);
    });
  },60000);
  it('survives concurrent commands and rejects bad input without leaking errors',async()=>{
    await clear();
    try {
      await withApi(local,async()=>{
        const propose=(key:string)=>call(editorial+'/pitches/propose',{method:'POST',body:{},key});
        const distinct=await Promise.all(Array.from({length:60},(_,i)=>propose(`distinct-${i}`)));
        expect(distinct.every(r=>r.status===202)).toBe(true);
        expect(await count('workflow_run')).toBe(60);
        const same=await Promise.all(Array.from({length:30},()=>propose('same')));
        expect(new Set(same.map(r=>r.data.runId)).size).toBe(1);
        expect(await count('workflow_run')).toBe(61);
        expect((await call(editorial+'/pitches/propose',{method:'POST',body:{changed:true},key:'same'})).status).toBe(409);

        // A rejected command stores no key, so the same key works once the request is corrected.
        const submit=(url:string,key?:string)=>call(editorial+'/submissions',{method:'POST',body:{url},key});
        const keys=await count('command_key');
        expect((await submit('https://fixture.local/bmw/unknown','submission')).status).toBe(422);
        expect(await count('command_key')).toBe(keys);
        expect((await submit('https://fixture.local/bmw/announcement-1','submission')).status).toBe(202);

        const repeated=await Promise.all(Array.from({length:20},()=>submit('https://fixture.local/bmw/ambiguous-trim')));
        expect(repeated.every(r=>r.status===202)).toBe(true);
        expect(new Set(repeated.map(r=>r.data.runId)).size).toBe(1);
        expect(await count('source_item')).toBe(2);

        const id='00000000-0000-0000-0000-000000000000';
        for(const [path,method] of [['/runs/abc','GET'],['/runs/abc/retry','POST'],['/pitches/abc/select','POST'],['/articles/abc/unpublish','POST'],[`/articles/${id}/revisions/abc`,'GET'],[`/articles/${id}/revisions/abc/approve`,'POST'],['/pitches?status=a&status=b','GET'],['/pitches?status=%00','GET']]) {
          const result=await call(editorial+path,{method,body:method==='POST'?{}:undefined});
          expect(result.status,path).toBe(422);
          expect(JSON.stringify(result.data),path).not.toContain('syntax');
        }
        expect((await call('/v1/publications/bmw-world/articles/%00')).status).toBe(422);
        expect((await call('/v1/publications/bmw-world/articles?cursor=a&cursor=b')).status).toBe(422);
        expect((await call(editorial+'/submissions',{method:'POST',body:'{broken'})).status).toBe(400);
        expect((await call(editorial+'/runs/'+id)).status).toBe(404);
      });
    } finally { await clear(); await pool.end(); }
  },90000);
});
