import { z } from 'zod';

export const evidenceSchema = z.object({ id:z.string(), url:z.string().url(), publisher:z.string(), excerpt:z.string(), retrievedAt:z.string() });
export const claimSchema = z.object({ id:z.string(), statement:z.string(), evidenceIds:z.array(z.string()).min(1), market:z.string(), variant:z.string().optional() });
export const researchSchema = z.object({ evidence:z.array(evidenceSchema).min(1), claims:z.array(claimSchema).min(1), unresolved:z.array(z.string()), conflicts:z.array(z.string()) });
export const revisionSchema = z.object({ title:z.string(), summary:z.string(), body:z.array(z.object({type:z.literal('paragraph'),text:z.string(),claimIds:z.array(z.string())})).min(1) });
export const triageSchema = z.object({eventKey:z.string().min(1),eventKind:z.enum(['announcement','regional_update']),market:z.string().min(1),variant:z.string().nullable(),action:z.enum(['new','duplicate','regional_update','review','skip']),reason:z.string().min(1)});
export const modelVerificationSchema=z.object({findings:z.array(z.object({severity:z.enum(['block','review','info']),reference:z.string(),reason:z.string(),recommendedFix:z.string()}))});
export const evergreenPitchSchema=z.object({format:z.enum(['model-guide','technology-explainer']),angle:z.string().min(8),readerQuestion:z.string().min(8),whyNow:z.string().min(3),modelIds:z.array(z.string().uuid()).min(1),startingSources:z.array(z.string().url()).min(1)});
export type PublicationScope = { id:string; slug:string; configVersion:number; config:Record<string,unknown> };
export type Research = z.infer<typeof researchSchema>;
export type Triage = z.infer<typeof triageSchema>;
export type Finding = { id:string; severity:'block'|'review'|'info'; code:string; reference:string; reason:string };
export type Verification = { outcome:'passed'|'review'|'blocked'; findings:Finding[] };

// Only spacing and a final full stop are ignored. Any other difference goes to a person.
function normalize(text:string) { return text.normalize('NFC').replace(/\s+/g,' ').trim().replace(/\.$/,''); }
function sentences(text:string) { return text.split(/(?<=[.!?])\s+/).map(normalize).filter(Boolean); }
// True when the text is made of whole statements and nothing else. A fragment can reverse a meaning, so it never matches.
function composedOf(text:string,statements:string[]) {
  const target=sentences(text), parts=statements.map(sentences).filter(part=>part.length);
  const reachable=new Set([0]);
  for(let at=0;at<target.length;at++) if(reachable.has(at)) for(const part of parts) if(part.every((sentence,i)=>target[at+i]===sentence)) reachable.add(at+part.length);
  return target.length>0 && reachable.has(target.length);
}
// A claim is quoted when its sentences appear, whole and in order, in a cited excerpt.
function quotes(excerpt:string,statement:string) {
  const source=sentences(excerpt), wanted=sentences(statement);
  return wanted.length>0 && source.some((_,start)=>wanted.every((sentence,i)=>source[start+i]===sentence));
}
function figures(text:string):string[] { return text.match(/\d+(?:[.,]\d+)*/g)??[]; }

export function verify(revision: z.infer<typeof revisionSchema>, research: Research):Verification {
  const claims = new Map(research.claims.map(c=>[c.id,c]));
  const evidence = new Map(research.evidence.map(e=>[e.id,e]));
  const findings:Finding[] = [];
  const add=(severity:Finding['severity'],code:string,reference:string,reason:string)=>{findings.push({id:`f${findings.length+1}`,severity,code,reference,reason});};
  const compare=(reference:string,text:string,statements:string[])=>{
    if(composedOf(text,statements)) return;
    add('review','wording',reference,'Text differs from the saved claims');
    const known=new Set(statements.flatMap(figures));
    const added=[...new Set(figures(text).filter(figure=>!known.has(figure)))];
    if(added.length) add('review','new-figure',reference,`Figures not in the saved claims: ${added.join(', ')}`);
  };
  const cited=new Set<string>();
  revision.body.forEach((block,index)=>{
    const reference=`paragraph ${index+1}`, statements:string[]=[];
    if(!block.claimIds.length) add('block','no-claim',reference,'Paragraph has no supporting claim');
    for (const id of new Set(block.claimIds)) {
      const claim = claims.get(id);
      if(!claim) { add('block','unknown-claim',reference,`Unknown claim ${id}`); continue; }
      const excerpts=claim.evidenceIds.map(e=>evidence.get(e)?.excerpt);
      if(!excerpts.length || excerpts.some(excerpt=>excerpt===undefined)) { add('block','missing-evidence',reference,`Claim ${id} cites missing evidence`); continue; }
      if(!excerpts.some(excerpt=>quotes(excerpt!,claim.statement))) {
        const known=new Set(excerpts.flatMap(excerpt=>figures(excerpt!)));
        const added=[...new Set(figures(claim.statement).filter(figure=>!known.has(figure)))];
        add('review','unquoted-claim',reference,`Claim ${id} is not quoted in its saved evidence; check that the evidence supports: "${claim.statement}"${added.length?` Figures not in the evidence: ${added.join(', ')}`:''}`);
      }
      cited.add(id); statements.push(claim.statement);
    }
    // A paragraph with no usable claim is already blocked.
    if(statements.length) compare(reference,block.text,statements);
  });
  const supported=[...cited].map(id=>claims.get(id)!.statement);
  compare('title',revision.title,supported);
  compare('summary',revision.summary,supported);
  for(const item of research.unresolved) add('review','unresolved','research',`Research needs editorial resolution: ${item}`);
  for(const item of research.conflicts) add('review','conflict','research',`Research needs editorial resolution: ${item}`);
  return outcomeOf(findings);
}
// Information notes never change the outcome.
export function outcomeOf(findings:Finding[]):Verification {
  return { outcome:findings.some(f=>f.severity==='block')?'blocked':findings.some(f=>f.severity==='review')?'review':'passed', findings };
}
export function withFindings(base:Verification,extra:Omit<Finding,'id'>[]):Verification {
  return outcomeOf([...base.findings,...extra.map((finding,index)=>({...finding,id:`f${base.findings.length+index+1}`}))]);
}

export type ModelCheckInput = { title:string; summary:string; paragraphs:{reference:string;text:string;claimIds:string[]}[]; claims:{id:string;statement:string;market:string;variant?:string}[]; evidence:{id:string;publisher:string;excerpt:string}[] };
export function modelCheckInput(revision:z.infer<typeof revisionSchema>,research:Research):ModelCheckInput {
  const used=new Set(revision.body.flatMap(block=>block.claimIds));
  const claims=research.claims.filter(claim=>used.has(claim.id));
  const evidenceIds=new Set(claims.flatMap(claim=>claim.evidenceIds));
  return {
    title:revision.title, summary:revision.summary,
    paragraphs:revision.body.map((block,index)=>({reference:`paragraph ${index+1}`,text:block.text,claimIds:block.claimIds})),
    claims:claims.map(({id,statement,market,variant})=>({id,statement,market,variant})),
    evidence:research.evidence.filter(item=>evidenceIds.has(item.id)).map(({id,publisher,excerpt})=>({id,publisher,excerpt})),
  };
}
const maxModelFindings=20, maxReason=600;
// Model output is untrusted. It can add review notes or information, never a block and never a clearance.
export function modelFindings(output:z.infer<typeof modelVerificationSchema>,input:ModelCheckInput):Omit<Finding,'id'>[] {
  const references=new Set(['title','summary','revision',...input.paragraphs.map(p=>p.reference)]);
  return output.findings.slice(0,maxModelFindings).map(item=>({
    severity:item.severity==='info'?'info' as const:'review' as const,
    code:'model-check',
    reference:references.has(item.reference)?item.reference:'revision',
    reason:`${item.reason} Suggested fix: ${item.recommendedFix}`.replace(/\s+/g,' ').trim().slice(0,maxReason),
  }));
}
