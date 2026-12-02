import PgBoss from 'pg-boss';
import { pool, transaction } from '@blog/db';
import { fixtureSource, fixtureTriage, fixtureResearch, fixtureDraft, fixtureEvergreenDraft, fixtureProposePitch, fixtureModelVerify, requireLiveModelAccess, runOpenAIStage, newsroomSourceSchema, fetchNewsroomFeed, parseNewsroomFeed } from '@blog/integrations';
import { verify, withFindings, modelCheckInput, modelFindings, modelVerificationSchema, type Finding, type PublicationScope } from '@blog/editorial';
import { pitchKey, publishingEnabled, releasable } from '@blog/publishing';

const connectionString=process.env.DATABASE_URL??'postgres://blog:blog@localhost:55432/blog';
const boss=new PgBoss({connectionString,archiveCompletedAfterSeconds:3600,deleteAfterDays:1});
boss.on('error',error=>console.error(`queue error: ${error.message}`));
await boss.start();
await boss.createQueue('workflow');
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
// Failures that repeating the same inputs cannot fix. They wait for a person instead of being retried.
class PermanentError extends Error {}
const configuredDelay=Number(process.env.WORKER_RETRY_DELAY_SECONDS);
const retry={retryLimit:3,retryDelay:Number.isInteger(configuredDelay)&&configuredDelay>0?configuredDelay:5,retryBackoff:true};

async function relay() {
  const rows=(await pool.query(`SELECT id,run_id,stage FROM outbox WHERE delivered_at IS NULL ORDER BY created_at LIMIT 20`)).rows;
  for(const row of rows) {
    await boss.send('workflow',{runId:row.run_id,stage:row.stage},{singletonKey:row.id,...retry});
    await pool.query('UPDATE outbox SET delivered_at=now() WHERE id=$1',[row.id]);
  }
}
async function scheduleDueProposals() {
  const publications=(await pool.query(`SELECT id,config,config_version FROM publication WHERE config #>> '{schedule,enabled}'='true'`)).rows;
  for(const publication of publications) await transaction(async client=>{
    const minutes=Number(publication.config.schedule?.proposalIntervalMinutes);
    if(!Number.isInteger(minutes)||minutes<1||minutes>525600) return;
    await client.query('INSERT INTO proposal_schedule_state(publication_id) VALUES($1) ON CONFLICT DO NOTHING',[publication.id]);
    const state=(await client.query('SELECT last_queued_at FROM proposal_schedule_state WHERE publication_id=$1 FOR UPDATE SKIP LOCKED',[publication.id])).rows[0];
    if(!state || (state.last_queued_at && Date.now()-new Date(state.last_queued_at).getTime()<minutes*60_000)) return;
    const run=(await client.query(`INSERT INTO workflow_run(publication_id,stage,config_version) VALUES($1,'propose_pitches',$2) RETURNING id`,[publication.id,publication.config_version])).rows[0];
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'propose_pitches')`,[publication.id,run.id]);
    await client.query('UPDATE proposal_schedule_state SET last_queued_at=now() WHERE publication_id=$1',[publication.id]);
  });
}
// Advisory check, run outside any transaction. Anything but a clean answer needs a person, and the model never clears a finding.
async function modelCheck(scope:PublicationScope,revision:any,runId:string,attempt:number):Promise<Omit<Finding,'id'>[]> {
  const settings=(scope.config.verification??{}) as {model?:unknown;dailyChecks?:unknown;pricePerMillionTokens?:{input?:number;output?:number}};
  if(settings.model===undefined) return [];
  const note=(code:string,reason:string)=>[{severity:'review' as const,code,reference:'revision',reason}];
  if(settings.model!=='fixture'&&settings.model!=='openai') return note('model-check-unavailable','Model check is misconfigured');
  if(settings.model==='openai') {
    try { requireLiveModelAccess(); } catch { return note('model-check-unavailable','Live model checks are not enabled'); }
    if(typeof (scope.config.models as any)?.verify!=='string') return note('model-check-unavailable','No verification model is configured');
  }
  if(settings.dailyChecks!==undefined) {
    if(!Number.isInteger(settings.dailyChecks)||(settings.dailyChecks as number)<0) return note('model-check-unavailable','Model check limit is misconfigured');
    const used=(await pool.query(`SELECT count(*)::int AS n FROM stage_attempt WHERE publication_id=$1 AND stage='verify' AND model IS NOT NULL AND started_at>now()-interval '24 hours'`,[scope.id])).rows[0].n;
    if(used>=(settings.dailyChecks as number)) return note('model-budget-exhausted','Daily model check limit reached; no model call was made');
  }
  const input=modelCheckInput(revision,revision.evidence);
  const model=settings.model==='fixture'?'fixture-verifier':(scope.config.models as any).verify as string;
  // Recorded before the call, so a call that fails still counts against the limit.
  await pool.query(`UPDATE stage_attempt SET model=$1,provider=$2 WHERE publication_id=$3 AND run_id=$4 AND stage='verify' AND attempt=$5`,[model,settings.model==='fixture'?'fixture-model':'openai',scope.id,runId,attempt]);
  try {
    const call=settings.model==='fixture'?fixtureModelVerify(scope,input):await runOpenAIStage('verify',modelVerificationSchema,scope,input);
    const price=settings.pricePerMillionTokens;
    const cost=price&&typeof price.input==='number'&&typeof price.output==='number'&&call.inputTokens!=null&&call.outputTokens!=null?(call.inputTokens*price.input+call.outputTokens*price.output)/1_000_000:null;
    await pool.query(`UPDATE stage_attempt SET provider_request_id=$1,input_tokens=$2,output_tokens=$3,estimated_cost_usd=$4,prompt_version=$5 WHERE publication_id=$6 AND run_id=$7 AND stage='verify' AND attempt=$8`,[call.providerRequestId,call.inputTokens,call.outputTokens,cost,call.promptVersion,scope.id,runId,attempt]);
    return modelFindings(call.output,input);
  } catch(error) {
    console.error(`model check failed for run ${runId}: ${(error as Error).message}`);
    return note('model-check-failed','Model check failed; no model findings are available');
  }
}
async function step(runId:string, stage:string) {
  const run=(await pool.query(`SELECT wr.*,p.slug,cv.config FROM workflow_run wr JOIN publication p ON p.id=wr.publication_id JOIN publication_config_version cv ON cv.publication_id=wr.publication_id AND cv.version=wr.config_version WHERE wr.id=$1`,[runId])).rows[0];
  if(!run || run.stage!==stage || run.status==='completed') return;
  const scope:PublicationScope={id:run.publication_id,slug:run.slug,configVersion:run.config_version,config:run.config};
  try {
    const sourceAdapter=stage==='propose_pitches'?'fixture':run.source_item_id?(await pool.query('SELECT adapter FROM source_item WHERE publication_id=$1 AND id=$2',[scope.id,run.source_item_id])).rows[0]?.adapter:'application';
    await pool.query(`INSERT INTO stage_attempt(publication_id,run_id,stage,attempt,provider,status,config_version,publication_settings) VALUES($1,$2,$3,$4,$5,'running',$6,$7) ON CONFLICT DO NOTHING`,[scope.id,runId,stage,run.attempt+1,sourceAdapter??'application',scope.configVersion,scope.config]);
    if(stage==='propose_pitches') {
      const models=(await pool.query('SELECT id,name FROM catalog_model WHERE publication_id=$1 ORDER BY name',[scope.id])).rows;
      const covered=(await pool.query(`SELECT DISTINCT am.model_id AS id FROM article_model am JOIN article a ON a.id=am.article_id AND a.publication_id=am.publication_id WHERE am.publication_id=$1 AND a.public_revision_id IS NOT NULL`,[scope.id])).rows.map(row=>row.id);
      const open=(await pool.query(`SELECT DISTINCT pm.model_id AS id FROM pitch_model pm JOIN pitch p ON p.id=pm.pitch_id AND p.publication_id=pm.publication_id WHERE pm.publication_id=$1 AND p.status IN ('proposed','selected')`,[scope.id])).rows.map(row=>row.id);
      const proposal=fixtureProposePitch(scope,{models,coveredModelIds:covered,openModelIds:open});
      await transaction(async client=>{
        let reason='No catalog gap available';
        if(proposal) {
          const pitch=(await client.query(`INSERT INTO pitch(publication_id,origin,format,angle,reader_question,why_now,starting_sources,pitch_key,actor) VALUES($1,'scheduled',$2,$3,$4,$5,$6,$7,'fixture-agent') ON CONFLICT(publication_id,pitch_key) DO NOTHING RETURNING id`,[scope.id,proposal.format,proposal.angle,proposal.readerQuestion,proposal.whyNow,JSON.stringify(proposal.startingSources),pitchKey(proposal)])).rows[0];
          if(pitch) {for(const modelId of proposal.modelIds) await client.query('INSERT INTO pitch_model(publication_id,pitch_id,model_id) VALUES($1,$2,$3)',[scope.id,pitch.id,modelId]);reason=`Proposed pitch ${pitch.id}`;}
          else reason='Existing pitch covers catalog gap';
        }
        await client.query(`UPDATE workflow_run SET status='completed',reason=$1,updated_at=now() WHERE id=$2`,[reason,runId]);
      });
    } else if(stage==='poll') {
      if(process.env.LIVE_SOURCE_MODE!=='true'||!Array.isArray(scope.config.sourceAdapters)||!scope.config.sourceAdapters.includes('bmw-newsroom')) throw new PermanentError('Live source polling is disabled');
      const entries=parseNewsroomFeed(await fetchNewsroomFeed(),5);
      let accepted=0;
      for(const entry of entries) await transaction(async client=>{
        const existing=(await client.query('SELECT id,checksum FROM source_item WHERE publication_id=$1 AND canonical_url=$2 FOR UPDATE',[scope.id,entry.canonicalUrl])).rows[0];
        if(existing?.checksum===entry.checksum) return;
        const item=existing??(await client.query(`INSERT INTO source_item(publication_id,canonical_url,checksum,snapshot,adapter) VALUES($1,$2,$3,$4,'bmw-newsroom') RETURNING id`,[scope.id,entry.canonicalUrl,entry.checksum,entry])).rows[0];
        if(existing) await client.query('UPDATE source_item SET checksum=$1,snapshot=$2 WHERE id=$3',[entry.checksum,entry,item.id]);
        const child=(await client.query(`INSERT INTO workflow_run(publication_id,source_item_id,stage,config_version) VALUES($1,$2,'ingest',$3) RETURNING id`,[scope.id,item.id,scope.configVersion])).rows[0];
        await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'ingest')`,[scope.id,child.id]);
        accepted++;
      });
      await pool.query(`UPDATE workflow_run SET status='completed',reason=$1,updated_at=now() WHERE id=$2`,[`${accepted} source items queued`,runId]);
    } else if(stage==='ingest') {
      const item=(await pool.query('SELECT * FROM source_item WHERE publication_id=$1 AND id=$2',[scope.id,run.source_item_id])).rows[0];
      const source=item.adapter==='bmw-newsroom'?newsroomSourceSchema.parse(item.snapshot):fixtureSource(item.canonical_url);
      await transaction(async client=>{
        await client.query('UPDATE source_item SET checksum=$1,snapshot=$2,retrieved_at=now() WHERE id=$3',[source.checksum,source,item.id]);
        const version=(await client.query(`INSERT INTO source_version(publication_id,source_item_id,checksum,snapshot,response_metadata) VALUES($1,$2,$3,$4,$5) ON CONFLICT(publication_id,source_item_id,checksum) DO UPDATE SET checksum=EXCLUDED.checksum RETURNING id`,[scope.id,item.id,source.checksum,source,{provider:item.adapter,feed:'https://newsroom.bmwgroup.com/global/feed/en'}])).rows[0];
        await client.query(`UPDATE workflow_run SET source_version_id=$1,stage='triage',status='queued',updated_at=now() WHERE id=$2 AND stage='ingest'`,[version.id,runId]);
        await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'triage') ON CONFLICT DO NOTHING`,[scope.id,runId]);
      });
    } else if(stage==='triage') {
      const item=(await pool.query('SELECT * FROM source_item WHERE publication_id=$1 AND id=$2',[scope.id,run.source_item_id])).rows[0];
      const decision=fixtureTriage(scope,item.snapshot);
      await transaction(async client=>{
        if(decision.action==='review'||decision.action==='skip') {
          await client.query(`UPDATE workflow_run SET status=$1,reason=$2,updated_at=now() WHERE id=$3`,[decision.action==='review'?'review':'completed',decision.reason,runId]);
          return;
        }
        let story=(await client.query('SELECT id FROM story WHERE publication_id=$1 AND event_key=$2 FOR UPDATE',[scope.id,decision.eventKey])).rows[0];
        if(!story) {
          await client.query(`INSERT INTO story(publication_id,source_item_id,status,event_key) VALUES($1,$2,'research',$3) ON CONFLICT DO NOTHING`,[scope.id,item.id,decision.eventKey]);
          story=(await client.query('SELECT id FROM story WHERE publication_id=$1 AND event_key=$2',[scope.id,decision.eventKey])).rows[0];
        }
        const relation=decision.action==='regional_update'?'regional_update':decision.action==='duplicate'?'translation':'primary';
        await client.query('INSERT INTO story_source(publication_id,story_id,source_item_id,relation) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[scope.id,story.id,item.id,relation]);
        if(decision.action==='new' && (await client.query('SELECT 1 FROM article WHERE publication_id=$1 AND story_id=$2',[scope.id,story.id])).rowCount) {
          const reason='Source changed; editor must select a revision proposal';
          await client.query(`UPDATE workflow_run SET status='review',reason=$1,updated_at=now() WHERE id=$2`,[reason,runId]);
          await client.query(`UPDATE story SET status='update_review',reason=$1 WHERE id=$2`,[reason,story.id]);
          return;
        }
        if(decision.action==='regional_update'||decision.action==='duplicate') {
          await client.query(`UPDATE workflow_run SET status=$1,reason=$2,updated_at=now() WHERE id=$3`,[decision.action==='regional_update'?'review':'completed',decision.reason,runId]);
          if(decision.action==='regional_update') await client.query(`UPDATE story SET status='update_review',reason=$1 WHERE id=$2`,[decision.reason,story.id]);
          return;
        }
        await client.query(`UPDATE workflow_run SET stage='research',status='queued',updated_at=now() WHERE id=$1 AND stage='triage'`,[runId]);
        await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'research') ON CONFLICT DO NOTHING`,[scope.id,runId]);
      });
    } else if(stage==='research') {
      const item=(await pool.query('SELECT * FROM source_item WHERE publication_id=$1 AND id=$2',[scope.id,run.source_item_id])).rows[0];
      const sourceVersion=(await pool.query('SELECT snapshot FROM source_version WHERE publication_id=$1 AND id=$2',[scope.id,run.source_version_id])).rows[0];
      const research=fixtureResearch(scope,{...sourceVersion.snapshot,publisher:item.adapter==='bmw-newsroom'?'BMW Group Newsroom':'Fixture publisher'});
      await transaction(async client=>{
        const story=run.pitch_id?(await client.query('SELECT selected_story_id AS id FROM pitch WHERE publication_id=$1 AND id=$2',[scope.id,run.pitch_id])).rows[0]:(await client.query('SELECT story_id AS id FROM story_source WHERE publication_id=$1 AND source_item_id=$2 ORDER BY story_id LIMIT 1',[scope.id,item.id])).rows[0];
        const brief=(await client.query(`INSERT INTO research_brief(publication_id,story_id,source_version_id,output) VALUES($1,$2,$3,$4) ON CONFLICT(publication_id,story_id,source_version_id) DO UPDATE SET source_version_id=EXCLUDED.source_version_id RETURNING id`,[scope.id,story.id,run.source_version_id,JSON.stringify(research)])).rows[0];
        for(const evidence of research.evidence) await client.query(`INSERT INTO evidence(publication_id,brief_id,source_version_id,local_id,canonical_url,publisher,excerpt,retrieved_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,[scope.id,brief.id,run.source_version_id,evidence.id,evidence.url,evidence.publisher,evidence.excerpt,evidence.retrievedAt]);
        for(const claim of research.claims) await client.query(`INSERT INTO claim(publication_id,brief_id,local_id,statement,market,variant,evidence_ids) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[scope.id,brief.id,claim.id,claim.statement,claim.market,claim.variant??null,JSON.stringify(claim.evidenceIds)]);
        if(item.adapter==='bmw-newsroom') {
          await client.query(`UPDATE workflow_run SET status='review',reason='Live model provider unavailable; saved research awaits editorial review',updated_at=now() WHERE id=$1`,[runId]);
          await client.query(`UPDATE story SET status='evidence_review',reason='Live model provider unavailable' WHERE id=$1`,[story.id]);
        } else {
          await client.query(`UPDATE workflow_run SET stage='draft',status='queued',updated_at=now() WHERE id=$1 AND stage='research'`,[runId]);
          await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'draft') ON CONFLICT DO NOTHING`,[scope.id,runId]);
        }
      });
    } else if(stage==='draft') {
      const item=(await pool.query('SELECT * FROM source_item WHERE publication_id=$1 AND id=$2',[scope.id,run.source_item_id])).rows[0];
      const pitch=run.pitch_id?(await pool.query('SELECT * FROM pitch WHERE publication_id=$1 AND id=$2',[scope.id,run.pitch_id])).rows[0]:null;
      const storyId=pitch?.selected_story_id??(await pool.query('SELECT story_id FROM story_source WHERE publication_id=$1 AND source_item_id=$2 ORDER BY story_id LIMIT 1',[scope.id,item.id])).rows[0]?.story_id;
      const brief=(await pool.query('SELECT output FROM research_brief WHERE publication_id=$1 AND story_id=$2 AND source_version_id=$3',[scope.id,storyId,run.source_version_id])).rows[0];
      if(!brief) throw new PermanentError('Saved research is missing');
      const draft=pitch?fixtureEvergreenDraft(scope,pitch,brief.output):fixtureDraft(scope,item.snapshot);
      await transaction(async client=>{
        let article=(await client.query('SELECT id,current_revision_id FROM article WHERE publication_id=$1 AND story_id=$2 FOR UPDATE',[scope.id,storyId])).rows[0];
        if(!article) {
          const slug=pitch?`${pitch.angle.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)}-${storyId.slice(0,8)}`:`fixture-announcement-${storyId.slice(0,8)}`;
          article=(await client.query(`INSERT INTO article(publication_id,story_id,slug,format) VALUES($1,$2,$3,$4) RETURNING id,current_revision_id`,[scope.id,storyId,slug,pitch?.format??'news-brief'])).rows[0];
          if(pitch) await client.query('INSERT INTO article_model(publication_id,article_id,model_id) SELECT publication_id,$1,model_id FROM pitch_model WHERE publication_id=$2 AND pitch_id=$3',[article.id,scope.id,pitch.id]);
        }
        let revisionId=article.current_revision_id;
        if(!revisionId) {
          const revision=(await client.query('INSERT INTO revision(publication_id,article_id,number,title,summary,body,evidence) VALUES($1,$2,1,$3,$4,$5,$6) RETURNING id',[scope.id,article.id,draft.title,draft.summary,JSON.stringify(draft.body),JSON.stringify(brief.output)])).rows[0];
          revisionId=revision.id;
          await client.query('UPDATE article SET current_revision_id=$1 WHERE id=$2',[revisionId,article.id]);
          if(item.snapshot.candidateImage) await client.query(`INSERT INTO asset(publication_id,source_version_id,origin,subject_match,rights_decision) VALUES($1,$2,'fixture candidate','unknown','unknown')`,[scope.id,run.source_version_id]);
        }
        await client.query(`UPDATE workflow_run SET article_id=$1,revision_id=$2,stage='verify',status='queued',updated_at=now() WHERE id=$3 AND stage='draft'`,[article.id,revisionId,runId]);
        await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'verify') ON CONFLICT DO NOTHING`,[scope.id,runId]);
      });
    } else if(stage==='verify') {
      const revision=(await pool.query('SELECT * FROM revision WHERE publication_id=$1 AND id=$2',[scope.id,run.revision_id])).rows[0];
      let result=verify(revision,revision.evidence);
      if(scope.config.release && (scope.config.release as any).imageOptional===false) {
        const approvedAssets=(await pool.query(`SELECT count(*)::int AS n FROM revision_asset ra JOIN asset a ON a.id=ra.asset_id AND a.publication_id=ra.publication_id WHERE ra.publication_id=$1 AND ra.revision_id=$2 AND a.rights_decision='approved' AND a.subject_match='matched'`,[scope.id,revision.id])).rows[0].n;
        if(!approvedAssets) result=withFindings(result,[{severity:'block',code:'image-required',reference:'revision',reason:'Approved image required by publication policy'}]);
      }
      result=withFindings(result,await modelCheck(scope,revision,runId,run.attempt+1));
      await transaction(async client=>{
        await client.query('INSERT INTO verification(publication_id,revision_id,outcome,findings) VALUES($1,$2,$3,$4) ON CONFLICT(publication_id,revision_id) DO NOTHING',[scope.id,revision.id,result.outcome,JSON.stringify(result.findings)]);
        await client.query(`UPDATE workflow_run SET status=$1,reason=$2,updated_at=now() WHERE id=$3 AND stage='verify'`,[result.outcome==='passed'?'completed':'review',result.findings.map(f=>`${f.reference}: ${f.reason}`).join('; ')||null,runId]);
        await client.query(`UPDATE story SET status=$1 WHERE publication_id=$2 AND id=(SELECT story_id FROM article WHERE id=$3)`,[result.outcome==='passed'?'review':'evidence_review',scope.id,run.article_id]);
      });
    } else if(stage==='release') {
      await transaction(async client=>{
        const article=(await client.query('SELECT * FROM article WHERE publication_id=$1 AND id=$2 FOR UPDATE',[scope.id,run.article_id])).rows[0];
        if(!article || article.current_revision_id!==run.revision_id || article.release_generation!==run.release_generation || !publishingEnabled()) throw new PermanentError('Release no longer eligible');
        // Release policy is read now, not from the run's pinned config. The row lock holds off config changes until commit.
        const policy=(await client.query('SELECT config FROM publication WHERE id=$1 FOR SHARE',[scope.id])).rows[0].config.release;
        if(policy?.pause===true) throw new PermanentError('Publication releases are paused');
        const verification=(await client.query('SELECT outcome,findings FROM verification WHERE publication_id=$1 AND revision_id=$2',[scope.id,run.revision_id])).rows[0];
        const overrides=(await client.query('SELECT finding_id FROM finding_override WHERE publication_id=$1 AND revision_id=$2',[scope.id,run.revision_id])).rows.map(row=>row.finding_id);
        const approval=(await client.query('SELECT 1 FROM approval WHERE publication_id=$1 AND revision_id=$2',[scope.id,run.revision_id])).rowCount;
        if(!releasable(verification,overrides) || !approval) throw new PermanentError('Verification or approval missing');
        const assets=(await client.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE a.rights_decision='approved' AND a.subject_match='matched' AND a.rights_proof IS NOT NULL)::int AS eligible FROM revision_asset ra JOIN asset a ON a.publication_id=ra.publication_id AND a.id=ra.asset_id WHERE ra.publication_id=$1 AND ra.revision_id=$2`,[scope.id,run.revision_id])).rows[0];
        if(assets.total!==assets.eligible || (assets.total===0 && policy?.imageOptional===false)) throw new PermanentError('Asset rights or image policy block release');
        if(article.public_revision_id!==run.revision_id) {
          const note=run.correction_note;
          // An unpublished article has no public pointer, so its last release is the prior public revision.
          const prior=article.public_revision_id??(await client.query('SELECT revision_id FROM release WHERE publication_id=$1 AND article_id=$2 ORDER BY created_at DESC LIMIT 1',[scope.id,article.id])).rows[0]?.revision_id??null;
          if(prior && !note) throw new PermanentError('Correction note required');
          // A revision is released once. The unique constraint rejects bringing back a withdrawn one.
          await client.query('INSERT INTO release(publication_id,article_id,revision_id,prior_revision_id,correction_note) VALUES($1,$2,$3,$4,$5)',[scope.id,article.id,run.revision_id,prior,note]);
          await client.query(`UPDATE article SET public_revision_id=$1,status='published' WHERE id=$2`,[run.revision_id,article.id]);
          await client.query(`INSERT INTO audit_event(publication_id,article_id,actor,action,detail) VALUES($1,$2,'worker','release',$3)`,[scope.id,article.id,{revisionId:run.revision_id,correctionNote:note}]);
        }
        await client.query(`UPDATE workflow_run SET status='completed',reason=NULL,updated_at=now() WHERE id=$1`,[runId]);
      });
    }
    await pool.query(`UPDATE stage_attempt SET status='completed',completed_at=now() WHERE publication_id=$1 AND run_id=$2 AND stage=$3 AND attempt=$4`,[scope.id,runId,stage,run.attempt+1]);
  } catch(error) {
    await pool.query(`UPDATE workflow_run SET status='failed',attempt=attempt+1,reason=$1,updated_at=now() WHERE id=$2`,[(error as Error).message,runId]);
    await pool.query(`UPDATE stage_attempt SET status='failed',reason=$1,completed_at=now() WHERE publication_id=$2 AND run_id=$3 AND stage=$4 AND attempt=$5`,[(error as Error).message,scope.id,runId,stage,run.attempt+1]);
    if(!(error instanceof PermanentError) && (error as Error).name!=='ZodError') throw error;
  }
}

await boss.work('workflow',async jobs=>{for(const job of jobs){const data=job.data as {runId:string;stage:string};await step(data.runId,data.stage);if(process.env.WORKER_STOP_AFTER_STAGE===data.stage) process.exit(78);}});
console.log('worker ready');
let lastScheduleCheck=0;
while(true){
  // A passing database failure must not end the loop. Undelivered rows stay in the outbox for the next pass.
  try {
    await relay();
    if(Date.now()-lastScheduleCheck>30_000){await scheduleDueProposals();lastScheduleCheck=Date.now();}
    await delay(500);
  } catch(error) { console.error(`worker loop failed: ${(error as Error).message}`); await delay(2000); }
}
