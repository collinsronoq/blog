import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { pool } from '../packages/db/src/index.js';
import { modelCheckInput, modelFindings, outcomeOf, withFindings, verify } from '../packages/editorial/src/index.js';
import { releasable } from '../packages/publishing/src/index.js';

const claim='BMW announced a fixture vehicle for the worldwide test publication.';
const research={evidence:[{id:'e1',url:'https://fixture.local/x',publisher:'Fixture publisher',excerpt:claim,retrievedAt:'2026-12-02T00:00:00Z'}],claims:[{id:'c1',statement:claim,evidenceIds:['e1'],market:'worldwide'}],unresolved:[],conflicts:[]};
const revision={title:claim,summary:claim,body:[{type:'paragraph' as const,text:claim,claimIds:['c1']}]};
const input=modelCheckInput(revision,research);
const finding=(severity:'block'|'review'|'info',reference='paragraph 1',reason='Reason')=>({severity,reference,reason,recommendedFix:'Fix'});

describe('Model check rules',()=>{
  it('lets model output add notes but never block or clear',()=>{
    const found=modelFindings({findings:[finding('block'),finding('review','title'),finding('info','summary'),finding('review','somewhere else')]},input);
    expect(found.map(f=>f.severity)).toEqual(['review','review','info','review']);
    expect(found.map(f=>f.reference)).toEqual(['paragraph 1','title','summary','revision']);
    expect(found.every(f=>f.code==='model-check')).toBe(true);
    expect(modelFindings({findings:Array.from({length:50},()=>finding('review'))},input)).toHaveLength(20);
    expect(modelFindings({findings:[finding('review','title','x'.repeat(5000))]},input)[0].reason.length).toBe(600);
    expect(modelFindings({findings:[]},input)).toEqual([]);
    const base=verify(revision,research);
    expect(base.outcome).toBe('passed');
    const merged=withFindings(base,found);
    expect(merged.outcome).toBe('review');
    expect(merged.findings.map(f=>f.id)).toEqual(['f1','f2','f3','f4']);
    const failed=withFindings(verify({...revision,body:[{...revision.body[0],claimIds:[]}]},research),found);
    expect(failed.outcome).toBe('blocked');
  });
  it('ignores information notes for outcome and overrides',()=>{
    const notes=withFindings({outcome:'passed',findings:[]},modelFindings({findings:[finding('info')]},input));
    expect(notes.outcome).toBe('passed');expect(releasable(notes,[])).toBe(true);
    const mixed=outcomeOf([{id:'f1',severity:'info',code:'a',reference:'title',reason:'r'},{id:'f2',severity:'review',code:'b',reference:'title',reason:'r'}]);
    expect(releasable(mixed,[])).toBe(false);expect(releasable(mixed,['f2'])).toBe(true);
  });
  it('sends the model only the cited claims and their evidence',()=>{
    const extra={...research,claims:[...research.claims,{id:'c2',statement:'Unused.',evidenceIds:['e1'],market:'worldwide'}],evidence:[...research.evidence,{id:'e2',url:'https://fixture.local/y',publisher:'Other',excerpt:'Unused.',retrievedAt:'2026-12-02T00:00:00Z'}]};
    const sent=modelCheckInput(revision,extra);
    expect(sent.claims.map(c=>c.id)).toEqual(['c1']);expect(sent.evidence.map(e=>e.id)).toEqual(['e1']);
  });
});

const base='http://127.0.0.1:3462', editorial='/v1/editor/publications/bmw-world';
const headers={authorization:'Bearer local-editor','content-type':'application/json'};
let api:ChildProcess,worker:ChildProcess;
function start(app:'api'|'worker') {return spawn(process.execPath,[new URL(`../apps/${app}/dist/index.js`,import.meta.url).pathname],{env:{...process.env,PORT:'3462',APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true',LIVE_SOURCE_MODE:'false',LIVE_MODEL_MODE:'false',OPENAI_API_KEY:''},stdio:'ignore'});}
async function call(path:string,method='GET',body?:unknown) {const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};}
async function until<T>(fn:()=>Promise<T|undefined>,timeout=45000):Promise<T> {const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value!==undefined)return value;await new Promise(resolve=>setTimeout(resolve,250));}throw new Error('Timed out waiting for run');}
const settled=(id:string,status:string)=>until(async()=>{const r=await call(editorial+'/runs/'+id);return r.data.status===status?r.data:undefined});
async function setVerification(verification:unknown) {
  await pool.query(`WITH updated AS (UPDATE publication SET config=CASE WHEN $1::jsonb IS NULL THEN config-'verification' ELSE jsonb_set(config,'{verification}',$1::jsonb) END,config_version=config_version+1 WHERE slug='bmw-world' RETURNING id,config_version,config) INSERT INTO publication_config_version(publication_id,version,config) SELECT * FROM updated`,[verification===null?null:JSON.stringify(verification)]);
}
async function submit(name:string,expected:'completed'|'review') {
  const r=await call(editorial+'/submissions','POST',{url:`https://fixture.local/bmw/${name}`});expect(r.status).toBe(202);
  await settled(r.data.runId,expected);
  const row=(await pool.query(`SELECT a.id AS article,a.current_revision_id AS revision,v.outcome,v.findings,sa.provider,sa.model,sa.prompt_version FROM workflow_run wr JOIN article a ON a.id=wr.article_id JOIN verification v ON v.revision_id=wr.revision_id JOIN stage_attempt sa ON sa.run_id=wr.id AND sa.stage='verify' WHERE wr.id=$1`,[r.data.runId])).rows[0];
  return row as {article:string;revision:string;outcome:string;findings:{id:string;severity:string;code:string;reference:string;reason:string}[];provider:string;model:string|null;prompt_version:string|null};
}
const codes=(row:{findings:{code:string}[]})=>row.findings.map(f=>f.code);

describe('Model check in the verify stage',()=>{
  it('adds advisory findings, fails safe and stops at the daily limit',async()=>{
    await pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
    await setVerification(null);
    api=start('api');worker=start('worker');
    try {
      await until(async()=>{try{return (await fetch(base+'/health')).ok?true:undefined}catch{return undefined}});

      // Without a configured check, hedged wording that matches its claim passes.
      const plain=await submit('speculative-report','completed');
      expect(plain.outcome).toBe('passed');expect(plain.model).toBeNull();

      await pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
      await setVerification({model:'fixture',dailyChecks:3});
      const flagged=await submit('speculative-report','review');
      expect(flagged.outcome).toBe('review');expect(codes(flagged)).toEqual(['model-check','model-check','model-check']);
      // The claim text appears in the title, summary and paragraph, so each is flagged.
      expect(flagged.findings.map(f=>f.reference)).toEqual(['title','summary','paragraph 1']);
      expect(flagged.findings.every(f=>f.severity==='review'&&f.reason.includes('Speculative wording'))).toBe(true);
      expect(flagged).toMatchObject({provider:'fixture-model',model:'fixture-verifier',prompt_version:'editorial-v2'});
      const path=editorial+'/articles/'+flagged.article+'/revisions/'+flagged.revision;
      expect((await call(path+'/approve','POST',{})).status).toBe(409);
      const overrides=flagged.findings.map(f=>({findingId:f.id,reason:'Hedged wording matches the source.'}));
      expect((await call(path+'/approve','POST',{overrides})).status).toBe(200);

      const failed=await submit('model-failure','review');
      expect(codes(failed)).toEqual(['model-check-failed']);
      expect(failed.findings[0].reason).not.toContain('Fixture model failure');

      const clean=await submit('announcement-1','completed');
      expect(clean).toMatchObject({outcome:'passed',model:'fixture-verifier'});
      expect((await pool.query(`SELECT count(*)::int AS n FROM stage_attempt WHERE stage='verify' AND model IS NOT NULL`)).rows[0].n).toBe(3);

      // A fourth check in the window makes no call and needs review.
      const edit=await call(editorial+'/articles/'+clean.article+'/revisions','POST',{title:claim,summary:claim,body:[{type:'paragraph',text:claim,claimIds:['c1']}]});
      await settled(edit.data.runId,'review');
      const limited=(await pool.query('SELECT outcome,findings FROM verification WHERE revision_id=$1',[edit.data.revisionId])).rows[0];
      expect(limited.outcome).toBe('review');expect(limited.findings.map((f:any)=>f.code)).toEqual(['model-budget-exhausted']);
      expect((await pool.query(`SELECT count(*)::int AS n FROM stage_attempt WHERE stage='verify' AND model IS NOT NULL`)).rows[0].n).toBe(3);

      // A configured live check that is not enabled makes no call and needs review.
      await setVerification({model:'openai'});
      const unavailable=await submit('missing-rights','review');
      expect(codes(unavailable)).toEqual(['model-check-unavailable']);
      expect(unavailable).toMatchObject({provider:expect.not.stringMatching(/openai/),model:null});

      await setVerification({model:'fixture',dailyChecks:'many'});
      expect(codes(await submit('unsupported-spec','review'))).toContain('model-check-unavailable');
    } finally {
      api?.kill();
      if(worker.exitCode===null){const exited=once(worker,'exit');worker.kill();await exited;}
      await setVerification(null);
      await pool.end();
    }
  },180000);
});
