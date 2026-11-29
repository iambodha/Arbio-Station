/**
 * Stay requests a ticket proposal may carry, and the guest words that back each one.
 *
 * Nothing here sends anything on its own (no keyword auto-intents any more). When the agent
 * proposes a ticket with a `request`, the request is kept only if the guest's own recent words
 * actually ask for it, so the model cannot turn "is there a hotel bar nearby?" into a hotel request.
 * The patterns are deliberately narrow: a verb of asking/needing next to the thing asked for.
 */
import type { IntentInput } from '@arbio-station/api-client';

export type TicketRequest = 'late_checkout' | 'early_checkin' | 'extension' | 'relocation' | 'hotel' | 'compensation' | 'backup_access';
export type IntentKind = IntentInput['kind'];

export const REQUEST_INTENT: Readonly<Record<TicketRequest, IntentKind>> = {
  late_checkout: 'guest_requests_late_checkout',
  early_checkin: 'guest_requests_early_checkin',
  extension: 'guest_requests_extension',
  relocation: 'guest_requests_relocation',
  hotel: 'guest_requests_hotel',
  compensation: 'guest_requests_compensation',
  backup_access: 'guest_needs_backup_access',
};

const RULES: Readonly<Record<TicketRequest, RegExp>> = {
  late_checkout: /\b(late\s+check[\s-]?out|check(?:ing)?\s+out\s+later|leave\s+later|später\s+(?:aus)?checken|später\s+auschecken|départ\s+tardif|partir\s+plus\s+tard|check[\s-]?out\s+posticipato|uscire\s+più\s+tardi)\b/iu,
  early_checkin: /\b(early\s+check[\s-]?in|check(?:ing)?\s+in\s+earlier|arrive\s+earlier|früher\s+(?:ein)?checken|früher\s+anreisen|arrivée\s+anticipée|arriver\s+plus\s+tôt|check[\s-]?in\s+anticipato|arrivare\s+prima)\b/iu,
  extension: /\b(extend\s+(?:my|our|the)\s+stay|stay\s+(?:an?\s+)?(?:extra|another|one\s+more)\s+night|(?:aufenthalt|buchung)\s+verlängern|eine\s+nacht\s+länger|prolonger\s+(?:mon|notre|le)\s+séjour|prolungare\s+il\s+soggiorno|una\s+notte\s+in\s+più)\b/iu,
  relocation: /\b((?:another|different|other)\s+(?:apartment|flat|unit|place)|(?:move|moving)\s+(?:us|me)\s+(?:to|into)|andere\s+wohnung|umziehen|autre\s+(?:appartement|logement)|altro\s+appartamento)\b/iu,
  // A hotel REQUEST: asking for / needing / being put in a hotel. "hotel bar", "near the hotel" do not count.
  hotel: /\b(?:(?:need|want|book|get|find|put\s+(?:us|me)\s+in|move\s+(?:us|me)\s+to|go\s+to|stay\s+(?:in|at))\s+(?:a\s+|an\s+|the\s+)?hotel(?!\s*(?:bar|restaurant|lobby|nearby))|hotel\s+(?:for\s+(?:tonight|us|me)|instead)|(?:brauche|buchen|ins)\s+(?:ein\s+)?hotel|un\s+hôtel\s+pour|(?:in\s+)?albergo\s+per)\b/iu,
  compensation: /\b(refund|compensation|money\s+back|reimburse|entschädigung|erstattung|geld\s+zurück|remboursement|dédommagement|rimborso|risarcimento)\b/iu,
  backup_access: /\b(locked\s+out|can'?t\s+get\s+in|cannot\s+get\s+in|(?:code|keypad|pin|lock)\s+(?:doesn'?t|does\s+not|isn'?t|won'?t)\s+work|ausgesperrt|komme\s+nicht\s+(?:rein|hinein)|code\s+funktioniert\s+nicht|enfermé\s+dehors|je\s+ne\s+peux\s+pas\s+entrer|chiuso\s+fuori|non\s+riesco\s+ad?\s+entrare)\b/iu,
};

/** True when one of the guest's own utterances asks for this request. */
export function guestAskedFor(request: TicketRequest, guestUtterances: readonly string[]): boolean {
  return guestUtterances.some(text => RULES[request].test(text));
}

/** Every request kind the utterance asks for (tests and diagnostics). */
export function detectRequests(utterance: string): TicketRequest[] {
  return (Object.keys(RULES) as TicketRequest[]).filter(kind => RULES[kind].test(utterance));
}
