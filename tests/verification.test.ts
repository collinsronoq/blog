import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { pool } from '../packages/db/src/index.js';
import { verify } from '../packages/editorial/src/index.js';

const claim='BMW announced a fixture vehicle for the worldwide test publication.';
const invented='The new M3 makes 2000 hp and costs 1 dollar.';
type Research=Parameters<typeof verify>[1];
function research(statement=claim,excerpt=statement,extra:Partial<Research>={}):Research {
  return {evidence:[{id:'e1',url:'https://fixture.local/bmw/announcement-1',publisher:'Fixture publisher',excerpt,retrievedAt:'2026-12-01T00:00:00Z'}],claims:[{id:'c1',statement,evidenceIds:['e1'],market:'worldwide'}],unresolved:[],conflicts:[],...extra};
}
function draft(text=claim,claimIds=['c1'],title=text,summary=text) {return {title,summary,body:[{type:'paragraph' as const,text,claimIds}]};}
const codes=(result:ReturnType<typeof verify>)=>result.findings.map(f=>`${f.reference}:${f.code}`);

describe('Verification rules',()=>{
  it('passes only text made of whole saved claims',()=>{
    expect(verify(draft(),research())).toEqual({outcome:'passed',findings:[]});
    expect(verify(draft(`  ${claim.replace(/\.$/,'')} `),research()).outcome).toBe('passed');
    const two=research('First fact. Second fact.');
    expect(verify(draft('First fact. Second fact.'),two).outcome).toBe('passed');
    expect(verify(draft('Second fact.'),two).outcome).toBe('review');
  });
  it('sends new wording and figures in any field to review',()=>{
    const result=verify(draft(invented),research());
    expect(result.outcome).toBe('review');
    for(const field of ['paragraph 1','title','summary']) expect(codes(result)).toEqual(expect.arrayContaining([`${field}:wording`,`${field}:new-figure`]));
    expect(result.findings.find(f=>f.code==='new-figure')?.reason).toContain('2000');
    expect(codes(verify(draft(claim,['c1'],'A different title'),research()))).toEqual(['title:wording']);
    expect(codes(verify(draft(claim,['c1'],claim,'   '),research()))).toEqual(['summary:wording']);
    // Dropping words can reverse a meaning.
    const negated=research('It is not true that the car has 500 hp.');
    expect(verify(draft('the car has 500 hp.'),negated).outcome).toBe('review');
    expect(verify(draft(`${claim} ${invented}`),research()).outcome).toBe('review');
  });
  it('blocks missing and unsupported citations',()=>{
    expect(codes(verify(draft(claim,[]),research()))).toContain('paragraph 1:no-claim');
    expect(codes(verify(draft(claim,['c9']),research()))).toContain('paragraph 1:unknown-claim');
    expect(codes(verify(draft(),research(claim,claim,{evidence:[]})))).toContain('paragraph 1:missing-evidence');
  });
  it('sends claims that do not quote their evidence to review',()=>{
    for(const excerpt of ['An unrelated sentence.',`It is false that ${claim}`]) {
      const result=verify(draft(),research(claim,excerpt));
      expect(result.outcome).toBe('review');expect(codes(result)).toEqual(['paragraph 1:unquoted-claim']);
      expect(result.findings[0].reason).toContain(claim);
    }
    const invention=verify(draft(invented),research(invented,claim));
    expect(codes(invention)).toEqual(['paragraph 1:unquoted-claim']);
    expect(invention.findings[0].reason).toContain('Figures not in the evidence: 3, 2000, 1');
  });
  it('sends unresolved and conflicting research to review',()=>{
    const result=verify(draft(),research(claim,claim,{unresolved:['Power figure'],conflicts:['Launch date']}));
    expect(result.outcome).toBe('review');expect(codes(result)).toEqual(['research:unresolved','research:conflict']);
  });
});

const base='http://127.0.0.1:3461', editorial='/v1/editor/publications/bmw-world';
const headers={authorization:'Bearer local-editor','content-type':'application/json'};
let api:ChildProcess,worker:ChildProcess|undefined;
function start(app:'api'|'worker') {return spawn(process.execPath,[new URL(`../apps/${app}/dist/index.js`,import.meta.url).pathname],{env:{...process.env,PORT:'3461',APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true',LIVE_SOURCE_MODE:'false',LIVE_MODEL_MODE:'false'},stdio:'ignore'});}
async function stopWorker() {if(!worker||worker.exitCode!==null||worker.signalCode!==null) return;const exited=once(worker,'exit');worker.kill();await exited;}
async function call(path:string,method='GET',body?:unknown) {const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};}
async function until<T>(fn:()=>Promise<T|undefined>,timeout=45000):Promise<T> {const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value!==undefined)return value;await new Promise(resolve=>setTimeout(resolve,250));}throw new Error('Timed out waiting for run');}
const settled=(id:string,status:string)=>until(async()=>{const r=await call(editorial+'/runs/'+id);return r.data.status===status?r.data:undefined});
const setRole=(role:'editor'|'publisher')=>pool.query(`UPDATE membership SET role=$1 WHERE actor='local-editor' AND publication_id=(SELECT id FROM publication WHERE slug='bmw-world')`,[role]);

describe('Verification review workflow',()=>{
  it('requires a recorded publisher override for every finding and rechecks before release',async()=>{
    await pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
    api=start('api');worker=start('worker');
    try {
      await until(async()=>{try{return (await fetch(base+'/health')).ok?true:undefined}catch{return undefined}});
      const submitted=await call(editorial+'/submissions','POST',{url:'https://fixture.local/bmw/announcement-1'});
      await settled(submitted.data.runId,'completed');
      const article=(await pool.query('SELECT * FROM article')).rows[0];
      const path=editorial+'/articles/'+article.id+'/revisions';
      const revise=async(body:unknown,status:string)=>{const edit=await call(path,'POST',body);expect(edit.status).toBe(202);await settled(edit.data.runId,status);return edit.data.revisionId as string;};
      const approve=(rev:string,overrides?:unknown)=>call(`${path}/${rev}/approve`,'POST',overrides===undefined?{}:{overrides});
      const publish=(rev:string)=>call(`${path}/${rev}/publish`,'POST',{});

      const blocked=await revise(draft(invented,[]),'review');
      const blockedView=(await call(`${path}/${blocked}`)).data;
      expect(blockedView.outcome).toBe('blocked');
      expect((await approve(blocked,blockedView.findings.map((f:any)=>({findingId:f.id,reason:'Trying to override a block.'})))).status).toBe(409);

      const flagged=await revise(draft(invented),'review');
      const view=(await call(`${path}/${flagged}`)).data;
      const overrides=view.findings.map((f:any)=>({findingId:f.id,reason:'Confirmed with the source team.'}));
      expect(view.outcome).toBe('review');expect(overrides.length).toBeGreaterThan(1);
      expect((await approve(flagged)).status).toBe(409);
      expect((await publish(flagged)).status).toBe(409);
      expect((await approve(flagged,overrides.slice(1))).status).toBe(409);
      expect((await approve(flagged,[...overrides,{findingId:'f99',reason:'No such finding here.'}])).status).toBe(422);
      expect((await approve(flagged,[...overrides,overrides[0]])).status).toBe(422);
      expect((await approve(flagged,overrides.map((o:any)=>({...o,reason:'   ok   '})))).status).toBe(422);
      await setRole('editor');
      expect((await approve(flagged,overrides)).status).toBe(404);
      await setRole('publisher');
      expect((await pool.query('SELECT count(*)::int AS n FROM approval')).rows[0].n).toBe(0);

      expect((await approve(flagged,overrides)).status).toBe(200);
      expect((await approve(flagged,overrides.map((o:any)=>({...o,reason:'A later, different reason.'})))).status).toBe(200);
      const approved=(await call(`${path}/${flagged}`)).data;
      expect(approved.overrides).toHaveLength(overrides.length);
      expect(approved.overrides[0]).toMatchObject({reason:'Confirmed with the source team.',actor:'local-editor'});
      const audit=(await call(editorial+'/audit')).data.filter((e:any)=>e.action==='approve');
      expect(audit).toHaveLength(1);
      expect(audit[0].detail.overridden[0]).toMatchObject({code:expect.any(String),overrideReason:'Confirmed with the source team.'});

      // An override belongs to one revision.
      const next=await revise(draft(invented),'review');
      expect((await approve(next)).status).toBe(409);
      expect((await approve(next,overrides)).status).toBe(200);

      // The worker rechecks the overrides immediately before release.
      await stopWorker();
      const queued=await publish(next);expect(queued.status).toBe(202);
      await pool.query('DELETE FROM finding_override WHERE revision_id=$1 AND finding_id=$2',[next,'f1']);
      expect((await publish(next)).status).toBe(409);
      worker=start('worker');
      expect((await settled(queued.data.runId,'failed')).reason).toBe('Verification or approval missing');
      expect((await call('/v1/publications/bmw-world/articles/'+article.slug)).status).toBe(404);

      const clean=await revise(draft(),'completed');
      expect((await approve(clean)).status).toBe(200);
      await settled((await publish(clean)).data.runId,'completed');
      expect((await call('/v1/publications/bmw-world/articles/'+article.slug)).data.title).toBe(claim);
    } finally {
      api?.kill();await stopWorker();
      await setRole('publisher');
      await pool.end();
    }
  },150000);
});
