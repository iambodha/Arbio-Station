import type { Ticket } from '@arbio-station/voice-contracts';
import type { UploadRef } from '../clients/types';
import type { GuestStage } from './stage';
import type { Locale } from './types';

type Ctx = {
  reservationId: string; unitId: string; guestStage: GuestStage; language: Locale;
  quotes: string[]; photos: UploadRef[]; decisions: { at: string; text: string }[];
  category?: string;
};

const URGENCY = { P0: 'urgent', P1: 'high', P2: 'medium', P3: 'low' } as const;
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const list = (xs: string[], empty: string) => (xs.length ? xs.join('\n') : empty);

/** Staff-facing case file. Pure. The guest UI never renders this. */
export function renderCaseMarkdown(t: Ticket, ctx: Ctx): string {
  const first = t.timeline[0]!.at, last = t.timeline.at(-1)!.at;
  return `---
caseId: ${t.id}
reservationId: ${ctx.reservationId}
unitId: ${ctx.unitId}
scope: ${t.scope}
category: ${ctx.category ?? 'other'}
urgency: ${URGENCY[t.urgency.level]}
guestStage: ${ctx.guestStage}
language: ${ctx.language}
createdAt: ${first}
updatedAt: ${last}
---
# ${t.title}

## Summary
${t.title}. ${t.urgency.reason}. Status: ${t.status}${t.waitingOn ? ` (waiting on ${t.waitingOn})` : ''}. ${t.guestStatus}

## Guest & stay
- Reservation: ${ctx.reservationId}
- Unit: ${ctx.unitId} (${t.city})
- Guest language: ${ctx.language}

## What the guest reported (verbatim quotes, translated if needed)
${list(ctx.quotes.map(q => `> ${q.replace(/\n/g, '\n> ')}`), '_No guest quotes recorded._')}

## Evidence (photos, sensor readings, device events)
${list(ctx.photos.map(p => `- ${p.kind}: ${p.name} (${p.url})`), '_None yet._')}

## What was already tried
_Not recorded yet._

## Guest decisions & consents (with timestamps)
${list(ctx.decisions.map(d => `- ${d.at}: ${d.text}`), '_No decisions yet._')}

## Open questions / what is still unknown
${t.waitingOn ? `- Waiting on: ${t.waitingOn}` : '_None recorded._'}

## Timeline
| Time | Source | Event |
| --- | --- | --- |
${t.timeline.map(e => `| ${e.at} | ${e.actor}${e.guestVisible ? '' : ' (internal)'} | ${cell(e.text)} |`).join('\n')}

## Suggested next step (from playbook — placeholder)
_Playbook not connected yet._
`;
}
