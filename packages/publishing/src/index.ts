import { z } from 'zod';

export const submissionSchema = z.object({ url: z.string().url().refine(value => value.startsWith('https://fixture.local/'), 'Phase 1 accepts fixture URLs only') });
export const draftSchema = z.object({ title: z.string().min(1), summary: z.string().min(1), body: z.array(z.object({ type: z.literal('paragraph'), text: z.string().min(1), claimIds: z.array(z.string()) })).min(1), correctionNote: z.string().optional() });
export const approveSchema = z.object({ overrides: z.array(z.object({ findingId: z.string(), reason: z.string().trim().min(10).max(500) })).default([]) });
// A revision is releasable when it passed, or when every finding of a reviewable result has a recorded override.
export function releasable(verification: { outcome: string; findings: { id: string; severity?: string }[] } | undefined, overriddenIds: string[]): boolean {
  if (verification?.outcome === 'passed') return true;
  return verification?.outcome === 'review' && verification.findings.filter(finding => finding.severity !== 'info').every(finding => overriddenIds.includes(finding.id));
}
export const publishSchema = z.object({ correctionNote: z.string().trim().min(1).optional() });
export const pitchInputSchema=z.object({format:z.enum(['model-guide','technology-explainer']),angle:z.string().trim().min(8).max(240),readerQuestion:z.string().trim().min(8).max(500),whyNow:z.string().trim().min(3).max(500),modelIds:z.array(z.string().uuid()).min(1).max(5),startingSources:z.array(z.string().url().refine(value=>value.startsWith('https://fixture.local/'),'Fixture source required for offline research')).min(1).max(5)});
export function pitchKey(input:{format:string;angle:string;modelIds:string[]}) {return [input.format,input.angle.toLowerCase().replace(/\s+/g,' ').trim(),...input.modelIds.slice().sort()].join(':');}
// Both checks are opt-in: a missing or misspelled setting grants nothing.
export function localEnvironment(): boolean { return process.env.APP_ENV === 'development' || process.env.APP_ENV === 'test'; }
export function publishingEnabled(): boolean { return (localEnvironment() || process.env.APP_ENV === 'staging') && process.env.PUBLISHING_ENABLED === 'true'; }
export class HttpError extends Error { constructor(public statusCode: number, message: string) { super(message); } }
