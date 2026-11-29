import type { Case } from '../domain/case.js';
import type { ActionType } from '../domain/enums.js';
import type { IntentKind, RequestItem } from '../domain/intent.js';
import type { RequestCheck, RequestCheckCode, RequestDetails } from '../domain/request.js';
import { isTerminal } from '../domain/status.js';

/**
 * What a guest sees of their own requests (GET /guest/requests): Station's instant check, the
 * live status and one timeline, in EN/DE/IT/FR. Templates only: the text is built from a closed
 * set of values (times, dates, an item, another flat's public name), never from notes, staff
 * text or the guest's own words, so nothing internal can reach the guest.
 */

export type RequestLanguage = 'en' | 'de' | 'it' | 'fr';

export const requestLanguageFor = (preferred: string | null | undefined): RequestLanguage => {
  const l = (preferred ?? '').slice(0, 2).toLowerCase();
  return l === 'de' || l === 'it' || l === 'fr' ? l : 'en';
};

export type GuestRequestKindCore =
  | 'guest_requests_late_checkout'
  | 'guest_requests_early_checkin'
  | 'guest_requests_extension'
  | 'guest_requests_item'
  | 'guest_requests_parking'
  | 'guest_requests_cleaning';

export const isGuestRequestKind = (kind: IntentKind): kind is GuestRequestKindCore =>
  kind === 'guest_requests_late_checkout' ||
  kind === 'guest_requests_early_checkin' ||
  kind === 'guest_requests_extension' ||
  kind === 'guest_requests_item' ||
  kind === 'guest_requests_parking' ||
  kind === 'guest_requests_cleaning';

export type RequestStatus = 'received' | 'checking' | 'approved' | 'declined' | 'done';
export type RequestStep = RequestStatus | 'checked';

export interface RequestRecord {
  /** The intent id (station stream GuestIntentReceived). */
  readonly intentId: string;
  readonly kind: GuestRequestKindCore;
  readonly ticketId: string | null;
  readonly details: RequestDetails;
  readonly check: RequestCheck | null;
  readonly occurredAt: string;
}

export interface GuestRequestView {
  readonly status: RequestStatus;
  readonly title: string;
  readonly statusText: string;
  /** Why it was declined (template; null unless declined). */
  readonly reason: string | null;
  readonly check: {
    readonly outcome: RequestCheck['outcome'];
    readonly text: string;
    readonly feeNote: string | null;
  } | null;
  /** Another request that would work, as a button. */
  readonly alternative: {
    readonly kind: IntentKind;
    readonly details: RequestDetails;
    readonly label: string;
  } | null;
  readonly timeline: readonly {
    readonly at: string;
    readonly step: RequestStep;
    readonly text: string;
  }[];
  readonly updatedAt: string;
}

// -------------------------------------------------------------------------------------------
// Templates
// -------------------------------------------------------------------------------------------

interface RequestTemplates {
  readonly title: Readonly<Record<GuestRequestKindCore, string>>;
  readonly item: Readonly<Record<RequestItem, string>>;
  readonly check: Readonly<Record<RequestCheckCode, string>>;
  /** Variant without the arrival time. */
  readonly lateNotPossibleNoTime: string;
  readonly fee: string;
  readonly alternative: string;
  readonly received: string;
  readonly checking: string;
  readonly approved: Readonly<Record<GuestRequestKindCore, string>>;
  readonly approvedPlain: string;
  readonly declined: string;
  readonly declinedGeneric: string;
  readonly done: Readonly<Record<GuestRequestKindCore, string>>;
  readonly step: Readonly<Record<'received' | 'checking', string>>;
  readonly weekdays: readonly string[];
  readonly months: readonly string[];
  /** "{weekday} {day} {month}" */
  readonly dayFormat: string;
}

const EN: RequestTemplates = {
  title: {
    guest_requests_late_checkout: 'Late check-out',
    guest_requests_early_checkin: 'Early check-in',
    guest_requests_extension: 'Stay longer',
    guest_requests_item: 'Something for the flat',
    guest_requests_parking: 'Parking space',
    guest_requests_cleaning: 'Extra cleaning',
  },
  item: {
    baby_cot: 'a baby cot',
    high_chair: 'a high chair',
    towels: 'extra towels',
    bedding: 'extra bedding',
    other: 'the item you asked for',
  },
  check: {
    late_checkout_possible: 'Looks possible: check-out at {time}. Arbio confirms shortly.',
    late_checkout_until:
      'Not at {requested}: a new guest arrives at {arrival}. Check-out until {time} works.',
    late_checkout_not_possible:
      'Not possible: a new guest arrives at {arrival} and the flat has to be cleaned first.',
    early_checkin_possible:
      'Looks possible: the flat should be ready by {time}. Arbio confirms shortly.',
    early_checkin_from:
      'Not at {requested}: the flat is ready at about {time}. Check-in from {time} works.',
    early_checkin_not_possible:
      'Not possible earlier: the flat is ready at about {time}, the usual check-in time.',
    extension_possible: 'Looks possible: the flat is free until {date}. Arbio confirms shortly.',
    extension_other_flat:
      'Not in this flat: another guest arrives on {date}. {unit} is free for the extra nights; Arbio gets in touch.',
    extension_not_possible:
      'Not possible: another guest arrives on {date} and no other Arbio flat nearby is free.',
    item_in_flat: 'Good news: the flat’s inventory lists {item}. Arbio tells you where it is.',
    item_bring:
      'Looks possible: {item} can be in the flat by {time} on {date}. Arbio confirms shortly.',
    item_checking: 'Arbio checks whether it is available and tells you shortly.',
    parking_checking:
      'Station cannot see the parking calendar yet. Arbio checks it and tells you shortly.',
    parking_none_on_site:
      'There is no parking at the building. Arbio tells you about the nearest garage.',
    cleaning_possible:
      'Looks possible: nothing else is planned in the flat on {date}. Arbio confirms shortly.',
    cleaning_already_planned: 'A cleaning is already planned on {date}.',
    cleaning_outside_stay:
      'An extra cleaning works only on a day between your arrival and your departure.',
  },
  lateNotPossibleNoTime:
    'Not possible: a new guest arrives the same day and the flat has to be cleaned first.',
  fee: 'If there is a fee, Arbio tells you before confirming.',
  alternative: 'Ask for {time} instead',
  received: 'Received. Arbio confirms shortly.',
  checking: 'Arbio is checking it now.',
  approved: {
    guest_requests_late_checkout: 'Confirmed: you can check out at {time}.',
    guest_requests_early_checkin: 'Confirmed: you can check in from {time}.',
    guest_requests_extension: 'Confirmed: your stay now ends on {date}.',
    guest_requests_item: 'Confirmed: {item} is on its way.',
    guest_requests_parking: 'Confirmed.',
    guest_requests_cleaning: 'Confirmed: an extra cleaning is planned on {date}.',
  },
  approvedPlain: 'Confirmed.',
  declined: 'Not possible this time. {reason}',
  declinedGeneric: 'Arbio could not arrange it this time.',
  done: {
    guest_requests_late_checkout: 'Done.',
    guest_requests_early_checkin: 'Done.',
    guest_requests_extension: 'Done.',
    guest_requests_item: 'Done: it should be in the flat now.',
    guest_requests_parking: 'Done: Arbio has dealt with your parking request.',
    guest_requests_cleaning: 'Done.',
  },
  step: { received: 'Request received', checking: 'Arbio is checking' },
  weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  dayFormat: '{weekday} {day} {month}',
};

const DE: RequestTemplates = {
  title: {
    guest_requests_late_checkout: 'Später Check-out',
    guest_requests_early_checkin: 'Früher Check-in',
    guest_requests_extension: 'Länger bleiben',
    guest_requests_item: 'Etwas für die Wohnung',
    guest_requests_parking: 'Parkplatz',
    guest_requests_cleaning: 'Zusätzliche Reinigung',
  },
  item: {
    baby_cot: 'ein Babybett',
    high_chair: 'ein Hochstuhl',
    towels: 'zusätzliche Handtücher',
    bedding: 'zusätzliche Bettwäsche',
    other: 'der gewünschte Gegenstand',
  },
  check: {
    late_checkout_possible: 'Sieht gut aus: Check-out um {time}. Arbio bestätigt in Kürze.',
    late_checkout_until:
      'Nicht um {requested}: Um {arrival} kommt ein neuer Gast. Check-out bis {time} geht.',
    late_checkout_not_possible:
      'Nicht möglich: Um {arrival} kommt ein neuer Gast, und die Wohnung muss vorher gereinigt werden.',
    early_checkin_possible:
      'Sieht gut aus: Die Wohnung sollte bis {time} bereit sein. Arbio bestätigt in Kürze.',
    early_checkin_from:
      'Nicht um {requested}: Die Wohnung ist gegen {time} bereit. Check-in ab {time} geht.',
    early_checkin_not_possible:
      'Früher geht es nicht: Die Wohnung ist erst gegen {time} bereit, zur üblichen Check-in-Zeit.',
    extension_possible: 'Sieht gut aus: Die Wohnung ist bis {date} frei. Arbio bestätigt in Kürze.',
    extension_other_flat:
      'Nicht in dieser Wohnung: Am {date} kommt ein anderer Gast. {unit} ist für die zusätzlichen Nächte frei; Arbio meldet sich.',
    extension_not_possible:
      'Nicht möglich: Am {date} kommt ein anderer Gast, und keine andere Arbio-Wohnung in der Nähe ist frei.',
    item_in_flat:
      'Gute Nachricht: Laut Inventar hat die Wohnung das schon ({item}). Arbio sagt dir, wo.',
    item_bring:
      'Sieht gut aus: Bis {time} am {date} kann es in der Wohnung sein ({item}). Arbio bestätigt in Kürze.',
    item_checking: 'Arbio prüft, ob es verfügbar ist, und sagt dir bald Bescheid.',
    parking_checking:
      'Station sieht den Parkkalender noch nicht. Arbio prüft ihn und sagt dir bald Bescheid.',
    parking_none_on_site: 'Am Haus gibt es keine Parkplätze. Arbio nennt dir die nächste Garage.',
    cleaning_possible:
      'Sieht gut aus: Am {date} ist sonst nichts in der Wohnung geplant. Arbio bestätigt in Kürze.',
    cleaning_already_planned: 'Am {date} ist schon eine Reinigung geplant.',
    cleaning_outside_stay:
      'Eine zusätzliche Reinigung geht nur an einem Tag zwischen Anreise und Abreise.',
  },
  lateNotPossibleNoTime:
    'Nicht möglich: Am selben Tag kommt ein neuer Gast, und die Wohnung muss vorher gereinigt werden.',
  fee: 'Falls etwas kostet, sagt Arbio es dir vor der Bestätigung.',
  alternative: 'Stattdessen {time} anfragen',
  received: 'Erhalten. Arbio bestätigt in Kürze.',
  checking: 'Arbio prüft es gerade.',
  approved: {
    guest_requests_late_checkout: 'Bestätigt: Du kannst um {time} auschecken.',
    guest_requests_early_checkin: 'Bestätigt: Du kannst ab {time} einchecken.',
    guest_requests_extension: 'Bestätigt: Dein Aufenthalt endet jetzt am {date}.',
    guest_requests_item: 'Bestätigt: Es ist unterwegs ({item}).',
    guest_requests_parking: 'Bestätigt.',
    guest_requests_cleaning: 'Bestätigt: Am {date} ist eine zusätzliche Reinigung geplant.',
  },
  approvedPlain: 'Bestätigt.',
  declined: 'Diesmal nicht möglich. {reason}',
  declinedGeneric: 'Arbio konnte es diesmal nicht einrichten.',
  done: {
    guest_requests_late_checkout: 'Erledigt.',
    guest_requests_early_checkin: 'Erledigt.',
    guest_requests_extension: 'Erledigt.',
    guest_requests_item: 'Erledigt: Es sollte jetzt in der Wohnung sein.',
    guest_requests_parking: 'Erledigt: Arbio hat sich um deine Parkplatz-Anfrage gekümmert.',
    guest_requests_cleaning: 'Erledigt.',
  },
  step: { received: 'Anfrage erhalten', checking: 'Arbio prüft' },
  weekdays: ['Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.', 'So.'],
  months: [
    'Jan.',
    'Feb.',
    'März',
    'Apr.',
    'Mai',
    'Juni',
    'Juli',
    'Aug.',
    'Sept.',
    'Okt.',
    'Nov.',
    'Dez.',
  ],
  dayFormat: '{weekday}, {day}. {month}',
};

const IT: RequestTemplates = {
  title: {
    guest_requests_late_checkout: 'Check-out posticipato',
    guest_requests_early_checkin: 'Check-in anticipato',
    guest_requests_extension: 'Restare più a lungo',
    guest_requests_item: "Qualcosa per l'appartamento",
    guest_requests_parking: 'Posto auto',
    guest_requests_cleaning: 'Pulizia extra',
  },
  item: {
    baby_cot: 'un lettino',
    high_chair: 'un seggiolone',
    towels: 'asciugamani extra',
    bedding: 'biancheria da letto extra',
    other: "l'articolo richiesto",
  },
  check: {
    late_checkout_possible: 'Sembra possibile: check-out alle {time}. Arbio conferma a breve.',
    late_checkout_until:
      'Non alle {requested}: alle {arrival} arriva un nuovo ospite. Il check-out fino alle {time} è possibile.',
    late_checkout_not_possible:
      "Non possibile: alle {arrival} arriva un nuovo ospite e prima l'appartamento va pulito.",
    early_checkin_possible:
      "Sembra possibile: l'appartamento dovrebbe essere pronto per le {time}. Arbio conferma a breve.",
    early_checkin_from:
      "Non alle {requested}: l'appartamento è pronto verso le {time}. Il check-in dalle {time} è possibile.",
    early_checkin_not_possible:
      "Prima non è possibile: l'appartamento è pronto solo verso le {time}, l'orario abituale.",
    extension_possible:
      "Sembra possibile: l'appartamento è libero fino a {date}. Arbio conferma a breve.",
    extension_other_flat:
      'Non in questo appartamento: il {date} arriva un altro ospite. {unit} è libero per le notti in più; Arbio ti contatta.',
    extension_not_possible:
      'Non possibile: il {date} arriva un altro ospite e nessun altro appartamento Arbio vicino è libero.',
    item_in_flat:
      "Buone notizie: secondo l'inventario nell'appartamento c'è {item}. Arbio ti dice dove.",
    item_bring:
      "Sembra possibile: {item} può essere nell'appartamento entro le {time} di {date}. Arbio conferma a breve.",
    item_checking: 'Arbio verifica se è disponibile e ti fa sapere a breve.',
    parking_checking:
      'Station non vede ancora il calendario dei parcheggi. Arbio lo controlla e ti fa sapere a breve.',
    parking_none_on_site:
      "Nell'edificio non ci sono parcheggi. Arbio ti indica il garage più vicino.",
    cleaning_possible:
      "Sembra possibile: il {date} non è previsto nient'altro nell'appartamento. Arbio conferma a breve.",
    cleaning_already_planned: 'È già prevista una pulizia il {date}.',
    cleaning_outside_stay: 'Una pulizia extra è possibile solo in un giorno tra arrivo e partenza.',
  },
  lateNotPossibleNoTime:
    "Non possibile: lo stesso giorno arriva un nuovo ospite e prima l'appartamento va pulito.",
  fee: 'Se è previsto un costo, Arbio te lo dice prima di confermare.',
  alternative: 'Chiedi invece per le {time}',
  received: 'Ricevuta. Arbio conferma a breve.',
  checking: 'Arbio sta verificando.',
  approved: {
    guest_requests_late_checkout: 'Confermato: puoi fare il check-out alle {time}.',
    guest_requests_early_checkin: 'Confermato: puoi fare il check-in dalle {time}.',
    guest_requests_extension: 'Confermato: il tuo soggiorno ora termina il {date}.',
    guest_requests_item: 'Confermato: {item} sta arrivando.',
    guest_requests_parking: 'Confermato.',
    guest_requests_cleaning: 'Confermato: è prevista una pulizia extra il {date}.',
  },
  approvedPlain: 'Confermato.',
  declined: 'Questa volta non è possibile. {reason}',
  declinedGeneric: 'Questa volta Arbio non è riuscita a organizzarlo.',
  done: {
    guest_requests_late_checkout: 'Fatto.',
    guest_requests_early_checkin: 'Fatto.',
    guest_requests_extension: 'Fatto.',
    guest_requests_item: "Fatto: ora dovrebbe essere nell'appartamento.",
    guest_requests_parking: 'Fatto: Arbio si è occupata della tua richiesta di parcheggio.',
    guest_requests_cleaning: 'Fatto.',
  },
  step: { received: 'Richiesta ricevuta', checking: 'Arbio sta verificando' },
  weekdays: ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'],
  months: ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'],
  dayFormat: '{weekday} {day} {month}',
};

const FR: RequestTemplates = {
  title: {
    guest_requests_late_checkout: 'Départ tardif',
    guest_requests_early_checkin: 'Arrivée anticipée',
    guest_requests_extension: 'Rester plus longtemps',
    guest_requests_item: "Quelque chose pour l'appartement",
    guest_requests_parking: 'Place de parking',
    guest_requests_cleaning: 'Ménage supplémentaire',
  },
  item: {
    baby_cot: 'un lit bébé',
    high_chair: 'une chaise haute',
    towels: 'des serviettes supplémentaires',
    bedding: 'du linge de lit supplémentaire',
    other: "l'article demandé",
  },
  check: {
    late_checkout_possible: 'Cela semble possible : départ à {time}. Arbio confirme sous peu.',
    late_checkout_until:
      "Pas à {requested} : un nouveau voyageur arrive à {arrival}. Un départ jusqu'à {time} est possible.",
    late_checkout_not_possible:
      "Pas possible : un nouveau voyageur arrive à {arrival} et l'appartement doit d'abord être nettoyé.",
    early_checkin_possible:
      "Cela semble possible : l'appartement devrait être prêt à {time}. Arbio confirme sous peu.",
    early_checkin_from:
      "Pas à {requested} : l'appartement est prêt vers {time}. Une arrivée dès {time} est possible.",
    early_checkin_not_possible:
      "Pas plus tôt : l'appartement n'est prêt que vers {time}, l'heure d'arrivée habituelle.",
    extension_possible:
      "Cela semble possible : l'appartement est libre jusqu'au {date}. Arbio confirme sous peu.",
    extension_other_flat:
      'Pas dans cet appartement : un autre voyageur arrive le {date}. {unit} est libre pour les nuits en plus ; Arbio vous contacte.',
    extension_not_possible:
      "Pas possible : un autre voyageur arrive le {date} et aucun autre appartement Arbio proche n'est libre.",
    item_in_flat:
      "Bonne nouvelle : selon l'inventaire, l'appartement dispose de {item}. Arbio vous dit où.",
    item_bring:
      "Cela semble possible : {item} peut être dans l'appartement avant {time} le {date}. Arbio confirme sous peu.",
    item_checking: "Arbio vérifie si c'est disponible et vous répond sous peu.",
    parking_checking:
      'Station ne voit pas encore le calendrier du parking. Arbio le vérifie et vous répond sous peu.',
    parking_none_on_site:
      "Il n'y a pas de parking dans l'immeuble. Arbio vous indique le garage le plus proche.",
    cleaning_possible:
      "Cela semble possible : rien d'autre n'est prévu dans l'appartement le {date}. Arbio confirme sous peu.",
    cleaning_already_planned: 'Un ménage est déjà prévu le {date}.',
    cleaning_outside_stay:
      "Un ménage supplémentaire n'est possible qu'un jour entre votre arrivée et votre départ.",
  },
  lateNotPossibleNoTime:
    "Pas possible : un nouveau voyageur arrive le même jour et l'appartement doit d'abord être nettoyé.",
  fee: "S'il y a des frais, Arbio vous le dit avant de confirmer.",
  alternative: 'Demander {time} à la place',
  received: 'Reçue. Arbio confirme sous peu.',
  checking: 'Arbio est en train de vérifier.',
  approved: {
    guest_requests_late_checkout: 'Confirmé : vous pouvez partir à {time}.',
    guest_requests_early_checkin: 'Confirmé : vous pouvez arriver dès {time}.',
    guest_requests_extension: 'Confirmé : votre séjour se termine maintenant le {date}.',
    guest_requests_item: 'Confirmé : {item} arrive.',
    guest_requests_parking: 'Confirmé.',
    guest_requests_cleaning: 'Confirmé : un ménage supplémentaire est prévu le {date}.',
  },
  approvedPlain: 'Confirmé.',
  declined: 'Pas possible cette fois. {reason}',
  declinedGeneric: "Arbio n'a pas pu l'organiser cette fois.",
  done: {
    guest_requests_late_checkout: 'Terminé.',
    guest_requests_early_checkin: 'Terminé.',
    guest_requests_extension: 'Terminé.',
    guest_requests_item: "Terminé : cela devrait être dans l'appartement maintenant.",
    guest_requests_parking: "Terminé : Arbio s'est occupé de votre demande de parking.",
    guest_requests_cleaning: 'Terminé.',
  },
  step: { received: 'Demande reçue', checking: 'Arbio vérifie' },
  weekdays: ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'],
  months: [
    'janv.',
    'févr.',
    'mars',
    'avr.',
    'mai',
    'juin',
    'juil.',
    'août',
    'sept.',
    'oct.',
    'nov.',
    'déc.',
  ],
  dayFormat: '{weekday} {day} {month}',
};

export const REQUEST_TEMPLATES: Readonly<Record<RequestLanguage, RequestTemplates>> = {
  en: EN,
  de: DE,
  it: IT,
  fr: FR,
};

const fill = (template: string, vars: Readonly<Record<string, string>>): string =>
  template
    .replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
    .replace(/\s{2,}/g, ' ')
    .trim();

/** "Tue 1 Dec" / "Di., 1. Dez." from a local date (pure: no clock). */
export const formatRequestDay = (date: string, lang: RequestLanguage): string => {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  const t = REQUEST_TEMPLATES[lang];
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return fill(t.dayFormat, {
    weekday: t.weekdays[weekday] ?? '',
    day: String(d),
    month: t.months[m - 1] ?? '',
  });
};

const capFirst = (s: string) => (s.length === 0 ? s : `${s[0]?.toUpperCase() ?? ''}${s.slice(1)}`);

/** Station's instant answer as a sentence. */
export const requestCheckText = (
  check: RequestCheck,
  details: RequestDetails,
  lang: RequestLanguage,
): string => {
  const t = REQUEST_TEMPLATES[lang];
  const v = check.values;
  if (check.code === 'late_checkout_not_possible' && !v.arrivalTime) return t.lateNotPossibleNoTime;
  return capFirst(
    fill(t.check[check.code], {
      time: v.time ?? '',
      requested: details.requestedTime ?? '',
      arrival: v.arrivalTime ?? '',
      date: v.date ? formatRequestDay(v.date, lang) : '',
      unit: v.unit ?? '',
      item: v.item ? t.item[v.item] : '',
    }),
  );
};

// -------------------------------------------------------------------------------------------
// Status from the ticket
// -------------------------------------------------------------------------------------------

/** The action whose approval means "yes" for each request kind. */
const YES_ACTION: Readonly<Partial<Record<GuestRequestKindCore, ActionType>>> = {
  guest_requests_late_checkout: 'approve_late_checkout',
  guest_requests_early_checkin: 'approve_early_checkin',
  guest_requests_extension: 'extend_stay',
  guest_requests_item: 'create_job',
  guest_requests_cleaning: 'create_job',
};

const later = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b);

/**
 * Where one request stands, from its ticket (pure):
 * - approved: the request's action (late check-out, extension, delivery job…) is approved or done;
 * - declined: that action was rejected, a person confirmed Station's "not possible", or the
 *   ticket was cancelled; the reason is a template (Station's check), never staff text;
 * - done: the ticket is closed (after an approval, or a request a person handled);
 * - checking: a person is on it (a decision, a claim, open work); received: nobody yet.
 */
export const guestRequestView = (
  record: RequestRecord,
  ticket: Case | null,
  lang: RequestLanguage,
): GuestRequestView => {
  const t = REQUEST_TEMPLATES[lang];
  const kind = record.kind;
  const details = record.details;
  const check = record.check;
  const checkText = check ? requestCheckText(check, details, lang) : null;
  const notPossible = check?.outcome === 'not_possible';
  const timeline: { at: string; step: RequestStep; text: string }[] = [
    { at: record.occurredAt, step: 'received', text: t.step.received },
  ];
  if (checkText) timeline.push({ at: record.occurredAt, step: 'checked', text: checkText });

  const proposal = ticket?.proposals.find((p) => p.trigger.ref === record.intentId);
  const decision = proposal
    ? ticket?.decisions.find(
        (d) => d.subject.kind === 'proposal' && d.subject.proposalId === proposal.id,
      )
    : undefined;
  const yesType = YES_ACTION[kind];
  const actions = (ticket?.actions ?? []).filter(
    (a) =>
      a.type === yesType &&
      Date.parse(a.proposedAt) >= Date.parse(record.occurredAt) &&
      (a.params.reservationId === undefined ||
        ticket?.refs.reservationIds.includes(String(a.params.reservationId))),
  );
  const yes = actions.find((a) => a.state === 'approved' || a.state === 'executed');
  const no = actions.find((a) => a.state === 'rejected');

  let status: RequestStatus = 'received';
  let at = record.occurredAt;
  let reason: string | null = null;
  const values: Record<string, string> = {
    time: '',
    date: '',
    item: details.item ? t.item[details.item] : t.item.other,
  };
  if (yes) {
    status = 'approved';
    at = yes.executedAt ?? yes.decidedAt ?? at;
    const p = yes.params;
    values.time =
      typeof p.newCheckOutTime === 'string'
        ? p.newCheckOutTime
        : typeof p.newCheckInTime === 'string'
          ? p.newCheckInTime
          : (details.requestedTime ?? '');
    const date =
      typeof p.newDepartureDate === 'string'
        ? p.newDepartureDate
        : typeof p.scheduledDate === 'string'
          ? p.scheduledDate
          : details.requestedDate;
    values.date = date ? formatRequestDay(date, lang) : '';
  } else if (no || (decision?.outcome === 'reject' && !notPossible)) {
    status = 'declined';
    at = no?.decidedAt ?? decision?.decidedAt ?? at;
  } else if (decision && notPossible && decision.outcome !== 'reject') {
    status = 'declined';
    at = decision.decidedAt;
  } else if (
    decision ||
    (ticket &&
      (ticket.assignee !== null ||
        ticket.status !== 'open' ||
        actions.some((a) => a.state === 'proposed')))
  ) {
    status = 'checking';
    at = decision?.decidedAt ?? ticket?.updatedAt ?? at;
  }
  if (ticket && isTerminal(ticket.status) && status !== 'declined') {
    if (ticket.status === 'cancelled' || (status !== 'approved' && notPossible)) {
      status = 'declined';
    } else {
      status = 'done';
    }
    at = later(ticket.updatedAt, at);
  } else if (ticket && status !== 'declined') {
    // The person finished the work for this request (delivery task, parking hold, answer):
    // done for the guest even while the ticket waits for its formal close.
    const work = ticket.subtickets.filter(
      (s) => Date.parse(s.createdAt) >= Date.parse(record.occurredAt),
    );
    const finished =
      work.length > 0 &&
      work.some((s) => s.status === 'done') &&
      work.every((s) => s.status === 'done' || s.status === 'cancelled') &&
      !actions.some((a) => a.state === 'proposed');
    if (finished) {
      const doneAt = work
        .map((s) => s.completedAt ?? ticket.updatedAt)
        .reduce((m, x) => later(x, m), at);
      if (status !== 'approved' && notPossible) {
        status = 'declined';
      } else {
        status = 'done';
      }
      at = doneAt;
    }
  }
  if (status === 'declined') {
    reason = notPossible && checkText ? checkText : t.declinedGeneric;
  }

  const statusText =
    status === 'received'
      ? t.received
      : status === 'checking'
        ? t.checking
        : status === 'approved'
          ? fill(t.approved[kind], values) || t.approvedPlain
          : status === 'declined'
            ? fill(t.declined, { reason: reason ?? t.declinedGeneric })
            : t.done[kind];
  if (status === 'checking') timeline.push({ at, step: 'checking', text: t.step.checking });
  if (status === 'approved' || status === 'declined' || status === 'done') {
    if (status === 'done' && yes) {
      timeline.push({
        at: yes.executedAt ?? yes.decidedAt ?? at,
        step: 'approved',
        text: fill(t.approved[kind], values) || t.approvedPlain,
      });
    }
    timeline.push({ at, step: status, text: statusText });
  }

  const alt = check?.alternative ?? null;
  const altTime = alt?.details.requestedTime;
  return {
    status,
    title: t.title[kind],
    statusText,
    reason,
    check: check
      ? {
          outcome: check.outcome,
          text: checkText ?? '',
          feeNote: check.feeMayApply ? t.fee : null,
        }
      : null,
    alternative:
      alt && altTime && status !== 'approved' && status !== 'done'
        ? { kind: alt.kind, details: alt.details, label: fill(t.alternative, { time: altTime }) }
        : null,
    timeline,
    updatedAt: timeline.reduce((m, e) => later(e.at, m), record.occurredAt),
  };
};
