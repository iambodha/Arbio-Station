/**
 * Closed, guest-safe lines Station may say about central processing. They state what is TRUE at
 * the moment they are produced (a case exists and humans/agents are reviewing it; a message is
 * stored but not handed on yet) and never claim an outcome (no "a technician is on the way").
 * Free text from cases, notes, evidence or tools never ends up here.
 */
export type GuestLine =
  /** At least one case is open/linked for the turn and the planner run has started. */
  | 'passed_to_team'
  /** Same as above but a human must approve the next step. */
  | 'colleague_reviewing'
  /** The turn is stored, but central processing failed: never say it was passed on. */
  | 'saved_not_passed'
  /** confirm-before-case: ask whether to pass the problem to the team. */
  | 'confirm_case'
  /** The guest declined the proposal. */
  | 'case_declined'
  /** A "fixed"/"still broken" signal reached the named case. */
  | 'signal_received'
  /** A human handoff was requested. */
  | 'handoff_requested';

const LINES: Readonly<Record<string, Readonly<Record<GuestLine, string>>>> = {
  en: {
    passed_to_team: "I've passed this to the team; they're reviewing it.",
    colleague_reviewing:
      "I've passed this to the team; a colleague is reviewing the next step now.",
    saved_not_passed:
      "I've saved your message, but I couldn't pass it to the team yet. I'm still trying.",
    confirm_case: 'Should I pass this to the team?',
    case_declined: "Okay, I won't pass it on. Tell me if anything changes.",
    signal_received: "Thanks, I've added that to your case for the team.",
    handoff_requested: "I've asked a colleague to take over; they'll get back to you.",
  },
  de: {
    passed_to_team: 'Ich habe das an das Team weitergegeben; es wird gerade geprüft.',
    colleague_reviewing:
      'Ich habe das an das Team weitergegeben; ein Kollege prüft gerade den nächsten Schritt.',
    saved_not_passed:
      'Ich habe Ihre Nachricht gespeichert, konnte sie aber noch nicht an das Team weitergeben. Ich versuche es weiter.',
    confirm_case: 'Soll ich das an das Team weitergeben?',
    case_declined: 'In Ordnung, ich gebe es nicht weiter. Sagen Sie mir, wenn sich etwas ändert.',
    signal_received: 'Danke, ich habe das für das Team zu Ihrem Fall hinzugefügt.',
    handoff_requested: 'Ich habe einen Kollegen gebeten zu übernehmen; er meldet sich bei Ihnen.',
  },
  it: {
    passed_to_team: 'Ho passato la richiesta al team; la stanno esaminando.',
    colleague_reviewing:
      'Ho passato la richiesta al team; un collega sta valutando ora il prossimo passo.',
    saved_not_passed:
      'Ho salvato il tuo messaggio, ma non sono ancora riuscito a passarlo al team. Sto riprovando.',
    confirm_case: 'Vuoi che passi la richiesta al team?',
    case_declined: "D'accordo, non la inoltro. Dimmi se cambia qualcosa.",
    signal_received: 'Grazie, ho aggiunto questa informazione alla tua richiesta per il team.',
    handoff_requested: 'Ho chiesto a un collega di subentrare; ti ricontatterà.',
  },
  fr: {
    passed_to_team: "J'ai transmis votre demande à l'équipe ; elle est en cours d'examen.",
    colleague_reviewing:
      "J'ai transmis votre demande à l'équipe ; un collègue examine maintenant la prochaine étape.",
    saved_not_passed:
      "J'ai enregistré votre message, mais je n'ai pas encore pu le transmettre à l'équipe. Je réessaie.",
    confirm_case: "Voulez-vous que je transmette cela à l'équipe ?",
    case_declined: "D'accord, je ne le transmets pas. Dites-moi si quelque chose change.",
    signal_received: "Merci, j'ai ajouté cela à votre dossier pour l'équipe.",
    handoff_requested: "J'ai demandé à un collègue de prendre le relais ; il vous recontactera.",
  },
};

/** The base language of a tag that has templates (`de-AT` → `de`), else English. */
export const lineLanguage = (language: string | null | undefined): string => {
  const base = (language ?? 'en').toLowerCase().split('-')[0] ?? 'en';
  return base in LINES ? base : 'en';
};

export const guestLine = (
  line: GuestLine,
  language: string | null | undefined,
): { text: string; language: string } => {
  const lang = lineLanguage(language);
  return { text: (LINES[lang] ?? (LINES.en as Record<GuestLine, string>))[line], language: lang };
};

/** The options offered with `confirm_case` (a yes/no question, not free interpretation). */
export const CONFIRM_OPTIONS: Readonly<Record<string, readonly [string, string]>> = {
  en: ['Yes, pass it on', 'Not now'],
  de: ['Ja, weitergeben', 'Jetzt nicht'],
  it: ['Sì, inoltra', 'Non ora'],
  fr: ['Oui, transmettre', 'Pas maintenant'],
};
