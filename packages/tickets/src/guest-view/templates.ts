import type { Category } from '../domain/enums.js';

/**
 * Guest-facing text. Templates only: no free text from cases, notes or data ever reaches a
 * guest, so internal notes, costs, names and other guests' data cannot leak by construction.
 * Variables are filled from a closed set ({topic}, {when}).
 */
export type GuestLanguage = 'en' | 'de';

export interface GuestTemplates {
  readonly topic: Readonly<Record<Category, string>>;
  readonly received: string;
  readonly working: string;
  readonly workingNext: string;
  readonly emergencyNext: string;
  readonly buildingWorking: string;
  readonly expectedBack: string;
  readonly noEtaYet: string;
  readonly sparePart: string;
  readonly partExpected: string;
  readonly partNoDate: string;
  readonly technicianBooked: string;
  readonly technicianAt: string;
  readonly arrivingBuilding: string;
  readonly arrivingNext: string;
  readonly readyAt: string;
  readonly readyNext: string;
  readonly bookingChange: string;
  readonly bookingChangeNext: string;
  /** HOW_WE_WORK §10.5: one option, an honest apology, the question whether they are happy to move. */
  readonly moveOffer: string;
  /** Said clearly when the other flat is smaller (downgrade). */
  readonly moveOfferDowngrade: string;
  readonly needAnswer: string;
  readonly needAnswerNext: string;
  readonly fixedConfirm: string;
  readonly fixedConfirmNext: string;
  readonly resolved: string;
  readonly resolvedNext: string;
  readonly closed: string;
  readonly weekdays: readonly string[];
  readonly months: readonly string[];
  readonly at: string;
}

const EN: GuestTemplates = {
  topic: {
    heating_hot_water: 'heating and hot water',
    water: 'water supply',
    power: 'electricity',
    access: 'door access',
    cleaning: 'cleaning',
    equipment: 'appliance',
    internet: 'internet',
    safety: 'smoke detector',
    pests: 'pest problem',
    mould_damp: 'damp and mould',
    noise: 'noise',
    double_booking: 'booking',
    stay_change: 'request about your stay',
    compensation: 'request',
    relocation: 'move to another apartment',
    parking: 'parking',
    item_request: 'request',
    other: 'request',
  },
  received: 'We have your message about the {topic} and are looking into it.',
  working: 'We are working on the {topic}.',
  workingNext: 'We will update you as soon as we know more.',
  emergencyNext: 'We will update you at least every 30 minutes.',
  buildingWorking: 'The building management is repairing the {topic} for the whole building.',
  expectedBack: 'Expected to work again: {when}.',
  noEtaYet: 'We do not have a time yet. We will tell you as soon as we do.',
  sparePart: 'The technician needs a spare part to repair the {topic}.',
  partExpected: 'The part is expected on {when}. Until then there is no safe quick fix.',
  partNoDate: 'There is no delivery date for the part yet.',
  technicianBooked: 'A technician is booked for the {topic}.',
  technicianAt: 'The technician comes on {when}.',
  arrivingBuilding:
    'Before you arrive: the {topic} in the building is being repaired by the building management.',
  arrivingNext: 'We will tell you before your arrival whether it works again.',
  readyAt: 'Your apartment will be ready on {when}.',
  readyNext: 'We will message you as soon as it is ready.',
  bookingChange: 'There is a change to your booking that we need to discuss with you.',
  bookingChangeNext: 'Please read our message and tell us if the proposal works for you.',
  moveOffer:
    'We are sorry. We can offer you another apartment from {when}. Would you like to move? Please answer us; we only move you when you say yes.',
  moveOfferDowngrade: 'The other apartment is smaller than yours; we want to be clear about that.',
  needAnswer: 'We need a short answer from you about the {topic}.',
  needAnswerNext: 'Please reply to our last message.',
  fixedConfirm: 'The {topic} should work again.',
  fixedConfirmNext: 'Please tell us if it does not.',
  resolved: 'The {topic} is solved.',
  resolvedNext: 'Thank you for your patience.',
  closed: 'This request is closed.',
  weekdays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  months: [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
  at: 'at',
};

const DE: GuestTemplates = {
  topic: {
    heating_hot_water: 'Heizung und Warmwasser',
    water: 'Wasserversorgung',
    power: 'Stromversorgung',
    access: 'Türzugang',
    cleaning: 'Reinigung',
    equipment: 'Gerät',
    internet: 'Internet',
    safety: 'Rauchmelder',
    pests: 'Schädlingsproblem',
    mould_damp: 'Feuchtigkeit und Schimmel',
    noise: 'Lärm',
    double_booking: 'Buchung',
    stay_change: 'Anfrage zu Ihrem Aufenthalt',
    compensation: 'Anfrage',
    relocation: 'Umzug in eine andere Wohnung',
    parking: 'Parken',
    item_request: 'Anfrage',
    other: 'Anfrage',
  },
  received: 'Wir haben Ihre Nachricht zum Thema {topic} erhalten und kümmern uns darum.',
  working: 'Wir arbeiten an: {topic}.',
  workingNext: 'Wir melden uns, sobald wir mehr wissen.',
  emergencyNext: 'Wir melden uns mindestens alle 30 Minuten.',
  buildingWorking: 'Die Hausverwaltung repariert {topic} für das ganze Haus.',
  expectedBack: 'Voraussichtlich wieder in Betrieb: {when}.',
  noEtaYet: 'Wir haben noch keine Uhrzeit. Wir sagen Ihnen sofort Bescheid.',
  sparePart: 'Für die Reparatur ({topic}) braucht der Techniker ein Ersatzteil.',
  partExpected:
    'Das Teil kommt voraussichtlich am {when}. Bis dahin gibt es keine sichere schnelle Lösung.',
  partNoDate: 'Für das Ersatzteil gibt es noch keinen Liefertermin.',
  technicianBooked: 'Ein Techniker ist gebucht ({topic}).',
  technicianAt: 'Der Techniker kommt am {when}.',
  arrivingBuilding:
    'Vor Ihrer Anreise: {topic} im Haus wird gerade von der Hausverwaltung repariert.',
  arrivingNext: 'Wir sagen Ihnen vor Ihrer Anreise, ob alles wieder funktioniert.',
  readyAt: 'Ihre Wohnung ist voraussichtlich am {when} fertig.',
  readyNext: 'Wir schreiben Ihnen, sobald sie fertig ist.',
  bookingChange: 'Es gibt eine Änderung bei Ihrer Buchung, die wir mit Ihnen besprechen möchten.',
  bookingChangeNext:
    'Bitte lesen Sie unsere Nachricht und sagen Sie uns, ob der Vorschlag für Sie passt.',
  moveOffer:
    'Es tut uns leid. Wir können Ihnen ab {when} eine andere Wohnung anbieten. Möchten Sie umziehen? Bitte antworten Sie uns; wir ziehen Sie nur um, wenn Sie zustimmen.',
  moveOfferDowngrade: 'Die andere Wohnung ist kleiner als Ihre; das möchten wir offen sagen.',
  needAnswer: 'Wir brauchen eine kurze Antwort von Ihnen ({topic}).',
  needAnswerNext: 'Bitte antworten Sie auf unsere letzte Nachricht.',
  fixedConfirm: '{topic}: sollte wieder funktionieren.',
  fixedConfirmNext: 'Bitte sagen Sie uns, falls nicht.',
  resolved: '{topic}: ist gelöst.',
  resolvedNext: 'Danke für Ihre Geduld.',
  closed: 'Diese Anfrage ist abgeschlossen.',
  weekdays: ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'],
  months: [
    'Januar',
    'Februar',
    'März',
    'April',
    'Mai',
    'Juni',
    'Juli',
    'August',
    'September',
    'Oktober',
    'November',
    'Dezember',
  ],
  at: 'um',
};

export const TEMPLATES: Readonly<Record<GuestLanguage, GuestTemplates>> = { en: EN, de: DE };

export const languageFor = (preferred: string): GuestLanguage => (preferred === 'de' ? 'de' : 'en');

/** Fills only whitelisted variables. */
export const fill = (template: string, vars: { readonly topic?: string; readonly when?: string }) =>
  template.replace('{topic}', vars.topic ?? '').replace('{when}', vars.when ?? '');
