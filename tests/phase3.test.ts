import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { pool } from '../packages/db/src/index.js';

const base='http://127.0.0.1:3458';
const editor=(publication:string)=>`/v1/editor/publications/${publication}`;
const headers={authorization:'Bearer local-editor','content-type':'application/json'};
let api:ChildProcess,worker:ChildProcess;
function start(app:'api'|'worker') {return spawn(process.execPath,[new URL(`../apps/${app}/dist/index.js`,import.meta.url).pathname],{env:{...process.env,PORT:'3458',APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true',LIVE_SOURCE_MODE:'false',LIVE_MODEL_MODE:'false'},stdio:'pipe'});}
async function call(path:string,method='GET',body?:unknown) {const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};}
async function until<T>(fn:()=>Promise<T|undefined>,timeout=60000):Promise<T> {const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value!==undefined)return value;await new Promise(resolve=>setTimeout(resolve,250));}throw new Error('Timed out waiting for Phase 3 workflow');}
async function complete(publication:string,runId:string) {return until(async()=>{const r=await call(editor(publication)+'/runs/'+runId);return r.data.status==='completed'?r.data:undefined});}
const reviewed=(publication:string,runId:string)=>until(async()=>{const r=await call(editor(publication)+'/runs/'+runId);return r.data.status==='review'?r.data:undefined});
// Evergreen fixtures add wording around their claims, so a publisher has to override each finding.
async function approve(publication:string,articleId:string,revisionId:string) {const path=editor(publication)+'/articles/'+articleId+'/revisions/'+revisionId;const found=await call(path);expect(found.data.outcome).toBe('review');return call(path+'/approve','POST',{overrides:found.data.findings.map((f:any)=>({findingId:f.id,reason:'Checked against the fixture source.'}))});}
async function createPitch(publication:string,body:unknown) {const r=await call(editor(publication)+'/pitches','POST',body);expect(r.status,JSON.stringify(r.data)).toBe(201);return r.data.pitchId as string;}
async function select(publication:string,pitchId:string) {const r=await call(editor(publication)+'/pitches/'+pitchId+'/select','POST',{});expect(r.status).toBe(202);await reviewed(publication,r.data.runId);return (await pool.query('SELECT * FROM article WHERE story_id=$1',[r.data.storyId])).rows[0];}
describe('Phase 3 evergreen workflow',()=>{
  it('selects editor and scheduled pitches into scoped guide and explainer drafts',async()=>{
    await pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
    await pool.query('DELETE FROM proposal_schedule_state');
    const bmw=(await pool.query(`SELECT id FROM publication WHERE slug='bmw-world'`)).rows[0];
    const second=(await pool.query(`SELECT id FROM publication WHERE slug='second-test'`)).rows[0];
    const bmwModel=(await pool.query('SELECT id FROM catalog_model WHERE publication_id=$1',[bmw.id])).rows[0];
    const secondModel=(await pool.query('SELECT id FROM catalog_model WHERE publication_id=$1',[second.id])).rows[0];
    const updated=(await pool.query(`UPDATE publication SET config=jsonb_set(config,'{schedule,enabled}','true'::jsonb),config_version=config_version+1 WHERE id=$1 RETURNING config,config_version`,[second.id])).rows[0];
    await pool.query('INSERT INTO publication_config_version(publication_id,version,config) VALUES($1,$2,$3)',[second.id,updated.config_version,updated.config]);
    api=start('api');worker=start('worker');
    try {
      await until(async()=>{try{return (await fetch(base+'/health')).ok?true:undefined}catch{return undefined}});
      const models=await call('/v1/publications/bmw-world/models');expect(models.data[0].stable_id).toBe('bmw-3-series');
      const generations=await call('/v1/publications/bmw-world/models/bmw-3-series/generations');expect(generations.data[0].variants[0].stableId).toBe('fixture-330i');
      expect((await call('/v1/publications/second-test/models/bmw-3-series/generations')).status).toBe(404);
      const guideInput={format:'model-guide',angle:'3 Series ownership guide',readerQuestion:'What defines this fixture generation?',whyNow:'The model catalog needs coverage.',modelIds:[bmwModel.id],startingSources:['https://fixture.local/bmw/guide-3-series']};
      const unselected=await createPitch('bmw-world',guideInput);
      expect((await call(editor('bmw-world')+'/pitches','POST',guideInput)).status).toBe(409);
      expect((await pool.query('SELECT count(*)::int AS n FROM workflow_run WHERE pitch_id=$1',[unselected])).rows[0].n).toBe(0);
      expect((await pool.query('SELECT count(*)::int AS n FROM research_brief')).rows[0].n).toBe(0);
      const explainerInput={format:'technology-explainer',angle:'Electric drive basics for BMW readers',readerQuestion:'How does this fixture electric drive work?',whyNow:'Technology coverage is missing.',modelIds:[bmwModel.id],startingSources:['https://fixture.local/bmw/explainer-electric-drive']};
      const explainerPitch=await createPitch('bmw-world',explainerInput);
      const guide=await select('bmw-world',unselected);const explainer=await select('bmw-world',explainerPitch);
      expect(guide.format).toBe('model-guide');expect(explainer.format).toBe('technology-explainer');
      expect((await call(editor('bmw-world')+'/pitches/'+unselected+'/select','POST',{})).status).toBe(409);
      expect((await call(editor('second-test')+'/pitches/'+unselected+'/select','POST',{})).status).toBe(404);
      const rows=(await pool.query('SELECT article_id,number,body FROM revision WHERE article_id=ANY($1::uuid[]) ORDER BY article_id,number',[[guide.id,explainer.id]])).rows;
      expect(rows).toHaveLength(2);expect(rows.every(row=>row.number===1)).toBe(true);
      expect((await call(editor('bmw-world')+'/articles/'+guide.id+'/revisions/'+guide.current_revision_id+'/publish','POST',{})).status).toBe(409);
      for(const article of [guide,explainer]) {
        const original=(await pool.query('SELECT * FROM revision WHERE id=$1',[article.current_revision_id])).rows[0];
        const edit=await call(editor('bmw-world')+'/articles/'+article.id+'/revisions','POST',{title:original.title+' updated',summary:original.summary,body:original.body});
        expect(edit.status).toBe(202);await reviewed('bmw-world',edit.data.runId);
        const current=(await pool.query('SELECT current_revision_id FROM article WHERE id=$1',[article.id])).rows[0].current_revision_id;
        expect((await pool.query('SELECT number FROM revision WHERE id=$1',[current])).rows[0].number).toBe(2);
        expect((await call(editor('bmw-world')+'/articles/'+article.id+'/revisions/'+article.current_revision_id+'/approve','POST',{})).status).toBe(409);
        expect((await approve('bmw-world',article.id,current)).status).toBe(200);
        article.current_revision_id=current;
      }
      const release=await call(editor('bmw-world')+'/articles/'+guide.id+'/revisions/'+guide.current_revision_id+'/publish','POST',{});expect(release.status).toBe(202);await complete('bmw-world',release.data.runId);
      const filtered=await call('/v1/publications/bmw-world/articles?format=model-guide&model=bmw-3-series');expect(filtered.data.items.map((x:any)=>x.slug)).toEqual([guide.slug]);
      expect((await call('/v1/publications/bmw-world/articles?format=technology-explainer')).data.items).toHaveLength(0);
      const scheduled=await until(async()=>{const r=await call(editor('second-test')+'/pitches?origin=scheduled');return r.data.length?r.data[0]:undefined});
      expect(scheduled.angle).toContain('series');expect(scheduled.model_ids).toContain(secondModel.id);
      expect((await pool.query('SELECT count(*)::int AS n FROM workflow_run WHERE pitch_id=$1',[scheduled.id])).rows[0].n).toBe(0);
      const secondGuide=await select('second-test',scheduled.id);
      const secondRevision=(await pool.query('SELECT * FROM revision WHERE id=$1',[secondGuide.current_revision_id])).rows[0];
      expect(secondRevision.body[0].text).toContain('Example Motors series');
      expect((await approve('second-test',secondGuide.id,secondGuide.current_revision_id)).status).toBe(200);
      expect((await call(editor('second-test')+'/articles/'+secondGuide.id+'/revisions/'+secondGuide.current_revision_id+'/publish','POST',{})).status).toBe(409);
      expect((await call(editor('second-test')+'/pitches','POST',{...guideInput,modelIds:[secondModel.id]})).status).toBe(422);
      const attempts=(await pool.query(`SELECT sa.stage,sa.publication_settings,sa.config_version FROM stage_attempt sa JOIN workflow_run wr ON wr.id=sa.run_id WHERE wr.pitch_id=$1 ORDER BY sa.started_at`,[scheduled.id])).rows;
      expect(attempts.map(row=>row.stage)).toEqual(expect.arrayContaining(['research','draft','verify']));
      expect(attempts.every(row=>row.publication_settings.brand==='Example Motors'&&row.publication_settings.terminology==='series'&&row.publication_settings.sourcePolicy==='fixture-example-v1'&&row.config_version===updated.config_version)).toBe(true);
      const proposalRun=await call(editor('second-test')+'/pitches/propose','POST',{});expect(proposalRun.status).toBe(202);await complete('second-test',proposalRun.data.runId);
      expect((await call(editor('second-test')+'/pitches?origin=scheduled')).data).toHaveLength(1);
    } finally {
      api?.kill();worker?.kill();
      const restored=(await pool.query(`UPDATE publication SET config=jsonb_set(config,'{schedule,enabled}','false'::jsonb),config_version=config_version+1 WHERE id=$1 RETURNING config,config_version`,[second.id])).rows[0];
      await pool.query('INSERT INTO publication_config_version(publication_id,version,config) VALUES($1,$2,$3)',[second.id,restored.config_version,restored.config]);
      await pool.end();
    }
  },180000);
});
