import type { IntentKind } from './bridge.ts';

/**
 * Deterministic guest-statement → intent detection on one guest utterance. Conservative on
 * purpose: the core decides what happens (a bot never confirms a fix or grants anything).
 */
const RULES: ReadonlyArray<readonly [IntentKind, RegExp]> = [
  ['guest_reports_still_broken', /\b(still\s+(broken|not\s+working|cold|leaking)|immer\s+noch\s+(kaputt|kalt)|happened\s+again)\b/i],
  ['guest_reports_fixed', /\b(it'?s\s+(fixed|working\s+again)|works\s+again|is\s+fixed\s+now|problem\s+(is\s+)?solved|funktioniert\s+wieder)\b/i],
  ['guest_needs_backup_access', /\b(locked\s+out|can'?t\s+get\s+in|cannot\s+get\s+in|(code|keypad|pin)\s+(doesn'?t|does\s+not|isn'?t)\s+work|need\s+(the|a|my)\s+(new\s+|backup\s+)?(code|key)|ausgesperrt)\b/i],
  ['guest_requests_late_checkout', /\b(late\s+check[\s-]?out|check\s+out\s+later|später\s+auschecken)\b/i],
  ['guest_requests_early_checkin', /\b(early\s+check[\s-]?in|check\s+in\s+earlier|früher\s+einchecken)\b/i],
  ['guest_requests_extension', /\b(extend\s+(my|our|the)\s+stay|stay\s+(an?\s+)?(extra|another|one\s+more)\s+night|verlängern)\b/i],
  ['guest_requests_hotel', /\b(hotel)\b/i],
  ['guest_requests_relocation', /\b(another|different|other)\s+(apartment|flat|unit)\b/i],
  ['guest_requests_compensation', /\b(refund|compensation|money\s+back|entschädigung|erstattung)\b/i],
];

export function detectIntentKinds(utterance: string): IntentKind[] {
  return RULES.filter(([, re]) => re.test(utterance)).map(([kind]) => kind);
}

/** What the agent may say after a backup-access intent: never a code. */
export function backupAccessReply(backupCodeReady: boolean): string {
  return backupCodeReady
    ? 'Your backup access is ready in the Arbio app on your phone. Please open the app to see it; I cannot read it out.'
    : 'I have passed your access problem on to our team. Once a person has checked it, your backup access will appear in the Arbio app. I cannot read codes out.';
}
