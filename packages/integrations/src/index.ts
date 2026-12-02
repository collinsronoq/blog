import { createHash } from 'node:crypto';
import { evergreenPitchSchema, modelVerificationSchema, researchSchema, revisionSchema, triageSchema, type ModelCheckInput, type PublicationScope, type Research } from '@blog/editorial';
export { fetchNewsroomFeed, parseNewsroomFeed, newsroomSourceSchema, NEWSROOM_FEED } from './newsroom.js';
export { requireLiveModelAccess, runOpenAIStage, promptVersion } from './model.js';
import { promptVersion } from './model.js';

type FixtureAnnouncement={title:string;summary:string;body:string;eventKey:string;action:'new'|'duplicate'|'regional_update'|'review'|'skip';market:string;variant:string|null;unresolved?:string[];candidateImage?:boolean};
const announcements:Record<string,FixtureAnnouncement> = {
  'https://fixture.local/bmw/announcement-1': {title:'BMW fixture announcement',summary:'A fixture announcement for the local publishing workflow.',body:'BMW announced a fixture vehicle for the worldwide test publication.',eventKey:'fixture-bmw-announcement-1',action:'new',market:'worldwide',variant:null},
  'https://fixture.local/bmw/announcement-1-translated': {title:'BMW fixture announcement',summary:'A translated fixture of the same event.',body:'BMW announced a fixture vehicle for the worldwide test publication.',eventKey:'fixture-bmw-announcement-1',action:'duplicate',market:'worldwide',variant:null},
  'https://fixture.local/bmw/announcement-1-regional': {title:'BMW fixture regional update',summary:'A fixture regional availability update.',body:'The fixture vehicle is proposed for a regional market.',eventKey:'fixture-bmw-announcement-1',action:'regional_update',market:'KE',variant:null},
  'https://fixture.local/bmw/ambiguous-trim': {title:'BMW fixture trim report',summary:'An ambiguous trim report.',body:'The report does not identify which trim is involved.',eventKey:'fixture-ambiguous-trim',action:'review',market:'unknown',variant:null},
  'https://fixture.local/bmw/unsupported-spec': {title:'BMW fixture specification',summary:'An unsupported specification.',body:'The fixture vehicle has an unconfirmed specification.',eventKey:'fixture-unsupported-spec',action:'new',market:'unknown',variant:null,unresolved:['Specification has no independent source evidence']},
  'https://fixture.local/bmw/missing-rights': {title:'BMW fixture image report',summary:'An image candidate with unknown rights.',body:'BMW announced a fixture vehicle without an approved image.',eventKey:'fixture-missing-rights',action:'new',market:'worldwide',variant:null,candidateImage:true},
  'https://fixture.local/bmw/speculative-report': {title:'BMW fixture speculative report',summary:'A report with hedged wording.',body:'BMW is reportedly planning a fixture vehicle for the worldwide test publication.',eventKey:'fixture-speculative-report',action:'new',market:'worldwide',variant:null},
  'https://fixture.local/bmw/model-failure': {title:'BMW fixture model failure',summary:'A report that makes the fixture model check fail.',body:'BMW announced a fixture vehicle. model-failure-fixture',eventKey:'fixture-model-failure',action:'new',market:'worldwide',variant:null},
  'https://fixture.local/bmw/guide-3-series': {title:'BMW 3 Series fixture reference',summary:'A synthetic model reference.',body:'The fixture model has a documented generation and market scope.',eventKey:'fixture-guide-3-series',action:'new',market:'worldwide',variant:null},
  'https://fixture.local/bmw/explainer-electric-drive': {title:'BMW electric drive fixture reference',summary:'A synthetic technology reference.',body:'The fixture electric drive converts stored energy into vehicle motion.',eventKey:'fixture-electric-drive',action:'new',market:'worldwide',variant:null},
  'https://fixture.local/second/guide-alpha': {title:'Example Alpha fixture reference',summary:'A synthetic independent publication reference.',body:'The Example Alpha fixture has a documented series and market scope.',eventKey:'fixture-example-alpha',action:'new',market:'worldwide',variant:null},
};
export function fixtureSource(url:string) {
  const announcement=announcements[url];
  if (!announcement) throw new Error('Unknown fixture URL');
  return { ...announcement, canonicalUrl:url, checksum:createHash('sha256').update(announcement.body).digest('hex') };
}
export function fixtureTriage(scope:PublicationScope,source:FixtureAnnouncement) {
  if(!scope.id || !scope.configVersion) throw new Error('Publication scope required');
  return triageSchema.parse({eventKey:source.eventKey,eventKind:source.action==='regional_update'?'regional_update':'announcement',market:source.market,variant:source.variant,action:source.action,reason:source.action==='review'?'Ambiguous trim requires editor decision':source.action==='regional_update'?'Regional facts require a revision proposal':source.action==='duplicate'?'Same announcement event':'Official fixture announcement'});
}
export function fixtureResearch(scope:PublicationScope, source:{canonicalUrl:string;body:string;market?:string;variant?:string|null;unresolved?:string[];publisher?:string}) {
  if (!scope.id || !scope.configVersion) throw new Error('Publication scope required');
  return researchSchema.parse({evidence:[{id:'e1',url:source.canonicalUrl,publisher:source.publisher??'Fixture publisher',excerpt:source.body,retrievedAt:new Date().toISOString()}],claims:[{id:'c1',statement:source.body,evidenceIds:['e1'],market:source.market??'worldwide',variant:source.variant??undefined}],unresolved:source.unresolved??[],conflicts:[]});
}
export function fixtureDraft(scope:PublicationScope, source:{body:string}) {
  if (!scope.id || !scope.configVersion) throw new Error('Publication scope required');
  return revisionSchema.parse({title:source.body,summary:source.body,body:[{type:'paragraph',text:source.body,claimIds:['c1']}]});
}
export function fixtureEvergreenDraft(scope:PublicationScope,pitch:{format:'model-guide'|'technology-explainer';angle:string;reader_question:string},research:Research) {
  if(!scope.id||!scope.configVersion) throw new Error('Publication scope required');
  if(!Array.isArray(scope.config.formats)||!scope.config.formats.includes(pitch.format)) throw new Error('Format disabled for publication');
  const term=String(scope.config.terminology??'model');
  const brand=String(scope.config.brand??'Publication');
  return revisionSchema.parse({title:pitch.angle,summary:pitch.reader_question,body:[{type:'paragraph',text:`${brand} ${term}: ${research.claims[0].statement}`,claimIds:[research.claims[0].id]}]});
}
export function fixtureProposePitch(scope:PublicationScope,input:{models:{id:string;name:string}[];coveredModelIds:string[];openModelIds:string[]}) {
  if(!scope.id||!scope.configVersion) throw new Error('Publication scope required');
  const model=input.models.find(candidate=>!input.coveredModelIds.includes(candidate.id)&&!input.openModelIds.includes(candidate.id));
  if(!model) return null;
  const term=String(scope.config.terminology??'model');
  const source=scope.config.evergreenSeedSource;
  if(typeof source!=='string') throw new Error('Publication starting source is not configured');
  return evergreenPitchSchema.parse({format:'model-guide',angle:`${model.name} ${term} guide`,readerQuestion:`What should readers know about the ${model.name} ${term}?`,whyNow:'Catalog coverage gap',modelIds:[model.id],startingSources:[source]});
}
// Deterministic stand-in for the model check. Hedged wording is flagged, a marker simulates an outage and another adds a note.
export function fixtureModelVerify(scope:PublicationScope,input:ModelCheckInput) {
  if(!scope.id||!scope.configVersion) throw new Error('Publication scope required');
  const texts=[{reference:'title',text:input.title},{reference:'summary',text:input.summary},...input.paragraphs];
  if(texts.some(item=>item.text.includes('model-failure-fixture'))) throw new Error('Fixture model failure');
  const findings=texts.flatMap(item=>[
    ...(/\b(reportedly|rumou?red|allegedly|expected to|might|could be)\b/i.test(item.text)?[{severity:'review' as const,reference:item.reference,reason:'Speculative wording',recommendedFix:'Attribute the statement or remove it'}]:[]),
    ...(item.text.includes('model-note-fixture')?[{severity:'info' as const,reference:item.reference,reason:'Fixture note',recommendedFix:'None'}]:[]),
  ]);
  return {output:modelVerificationSchema.parse({findings}),provider:'fixture-model',providerRequestId:null,model:'fixture-verifier',promptVersion,inputTokens:0,outputTokens:0};
}
