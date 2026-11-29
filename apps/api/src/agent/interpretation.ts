import {
  LanguageTagSchema,
  type ProblemCategory,
  ProblemCategorySchema,
  type ProblemFingerprint,
} from '@arbio-station/contracts';
import { z } from 'zod';

/**
 * Turn interpretation contract (V-009). Raw normalized guest turns are interpreted HERE, not
 * in voice: problems with fingerprint fields (object, location, symptom, time), every intent in
 * the turn (multi-intent), status per problem with negation handled ("wifi is back" vs "wifi is
 * not back"), language and urgency. Correlation (W3a) consumes this; nothing here changes case
 * state. A "resolved" mention is a CLAIM that needs confirmation (A-021), never a fix.
 */

export const INTENT_KINDS = [
  'report_problem',
  'report_still_broken',
  'report_fixed',
  'ask_question',
  'ask_status',
  'request_change',
  'request_human',
  'request_compensation',
  'complaint',
  'provide_info',
  'greeting',
  'thanks',
  'other',
] as const;
export type IntentKind = (typeof INTENT_KINDS)[number];

export const ObjectKindSchema = z.enum([
  'equipment',
  'device',
  'unit',
  'building_system',
  'reservation',
  'service',
  'none',
]);

export const MentionStatusSchema = z.enum(['reported', 'still_broken', 'resolved', 'requested']);
export type MentionStatus = z.infer<typeof MentionStatusSchema>;

export const UrgencySchema = z.enum(['low', 'normal', 'high', 'emergency']);
export type Urgency = z.infer<typeof UrgencySchema>;

export const ProblemMentionSchema = z.object({
  ref: z.string().regex(/^p\d{1,2}$/),
  category: ProblemCategorySchema,
  object: z.object({ kind: ObjectKindSchema, label: z.string().max(200).nullable() }),
  room: z.string().max(100).nullable(),
  symptom: z.string().min(1).max(200),
  status: MentionStatusSchema,
  since: z.string().max(100).nullable().describe('Time as the guest said it ("since last night").'),
  safetyRisk: z.boolean(),
  vulnerableGuests: z.boolean(),
  quote: z.string().max(500).describe('The part of the turn this mention comes from.'),
});
export type ProblemMention = z.infer<typeof ProblemMentionSchema>;

export const TurnIntentSchema = z.object({
  kind: z.enum(INTENT_KINDS),
  problemRef: z
    .string()
    .regex(/^p\d{1,2}$/)
    .nullable(),
  text: z.string().max(500),
});
export type TurnIntent = z.infer<typeof TurnIntentSchema>;

/** What the model must return for task `interpret_turn`. */
export const TurnInterpretationOutputSchema = z.object({
  problems: z.array(ProblemMentionSchema).max(8),
  intents: z.array(TurnIntentSchema).min(1).max(12),
  language: LanguageTagSchema,
  urgency: UrgencySchema,
});
export const TurnInterpretationSchema = TurnInterpretationOutputSchema;
export type TurnInterpretationOutput = z.infer<typeof TurnInterpretationOutputSchema>;

/** Read-only view accepted by planners (model output, rules output or a full interpretation). */
export interface InterpretationLike {
  readonly problems: readonly ProblemMention[];
  readonly intents: readonly TurnIntent[];
  readonly language: string;
  readonly urgency: Urgency;
}

export interface InterpretedProblem extends ProblemMention {
  readonly fingerprint: ProblemFingerprint;
  /** True for `resolved`: a guest claim that a verifier must confirm (A-021). */
  readonly requiresConfirmation: boolean;
}

export interface TurnInterpretation {
  readonly problems: readonly InterpretedProblem[];
  readonly intents: readonly TurnIntent[];
  readonly language: string;
  readonly urgency: Urgency;
  readonly interpreterId: string;
  readonly degraded: boolean;
  readonly degradedReason: string | null;
  readonly notes: readonly string[];
}

// ---------------------------------------------------------------------------------------------
// rules@1 interpreter (deterministic; fallback when no model, and safety floor under the model)
// ---------------------------------------------------------------------------------------------

interface ObjectDef {
  readonly label: string;
  readonly kind: z.infer<typeof ObjectKindSchema>;
  readonly category: ProblemCategory;
  readonly re: RegExp;
  /** Request-type objects become `requested` mentions even without a symptom. */
  readonly request?: boolean;
  /** Inherited from the case (the clause named no object). */
  readonly inherited?: boolean;
}

const OBJECTS: readonly ObjectDef[] = [
  {
    label: 'smoke detector',
    kind: 'device',
    category: 'safety',
    re: /\b(smoke (?:alarm|detector)|rauchmelder|rilevatore di fumo|d[ée]tecteur de fum[ée]e)/i,
  },
  {
    label: 'hot water',
    kind: 'building_system',
    category: 'heating_hot_water',
    re: /\b(hot water|warm ?wasser|hei(?:ß|ss)es wasser|acqua calda|eau chaude|agua caliente|showers?|dusche|doccia|douche)\b/i,
  },
  {
    label: 'heating',
    kind: 'building_system',
    category: 'heating_hot_water',
    re: /\b(heating|heaters?|radiators?|boiler|thermostat|heizung\w*|heizk(?:ö|oe|.)rper|therme|heizl(?:ü|ue|.)fter|riscaldamento|termosifon[ei]|caldaia|chauffage|radiateur|chaudi.re|calefacci.n)\b/i,
  },
  {
    label: 'wifi',
    kind: 'service',
    category: 'internet',
    re: /\b(wi-?fi|wlan|internet|router)\b/i,
  },
  {
    label: 'oven',
    kind: 'equipment',
    category: 'equipment',
    re: /\b(oven|backofen|ofen|forno|four)\b/i,
  },
  {
    label: 'stove',
    kind: 'equipment',
    category: 'equipment',
    re: /\b(stove|hob|cooktop|herd|kochfeld|piano cottura|fornelli|plaques?)\b/i,
  },
  {
    label: 'dishwasher',
    kind: 'equipment',
    category: 'equipment',
    re: /\b(dishwasher|geschirrsp.ler|sp.lmaschine|lavastoviglie|lave-vaisselle)\b/i,
  },
  {
    label: 'washing machine',
    kind: 'equipment',
    category: 'equipment',
    re: /\b(washing machine|washer|waschmaschine|lavatrice|lave-linge)\b/i,
  },
  {
    label: 'fridge',
    kind: 'equipment',
    category: 'equipment',
    re: /\b(fridge|refrigerator|freezer|k.hlschrank|frigo(?:rifero)?|r.frig.rateur)\b/i,
  },
  {
    label: 'coffee machine',
    kind: 'equipment',
    category: 'equipment',
    re: /\b(coffee (?:machine|maker)|espresso machine|kaffeemaschine|macchina del caff.|cafeti.re)\b/i,
  },
  {
    label: 'tv',
    kind: 'equipment',
    category: 'equipment',
    re: /\b(tv|television|fernseher|televisore|t.l.)\b/i,
  },
  {
    label: 'door lock',
    kind: 'device',
    category: 'access',
    re: /\b(door ?locks?|locks?|smart ?lock|nuki|keypad|intercom|buzzer|gegensprechanlage|door ?code|access ?code|key ?box|keys?|schl(?:ü|ue|.)sseln?|t(?:ü|ue|.)rschloss|schloss|t(?:ü|ue|.)rcode|haust(?:ü|ue|.)r(?:en)?|wohnungst(?:ü|ue|.)r(?:en)?|t(?:ü|ue)r(?:en)?|door|chiavi?|serratura|cl[ée]s?|serrure)\b/i,
  },
  {
    label: 'toilet',
    kind: 'equipment',
    category: 'water',
    re: /\b(toilet|wc|toilette|klo|gabinetto|drain|abfluss|scarico)\b/i,
  },
  {
    label: 'plumbing',
    kind: 'building_system',
    category: 'water',
    re: /\b(water ?pipes?|pipes?|plumbing|sink|tap|faucet|wasserrohr\w*|rohrbruch|wasserleitung\w*|wasserhahn|waschbecken|tubo|rubinetto|tuyau)\b/i,
  },
  {
    label: 'power',
    kind: 'building_system',
    category: 'power',
    re: /\b(power|electricity|fuse|breaker|blackout|strom(?:ausfall)?|sicherung\w*|corrente|elettricit.|.lectricit.|courant)\b/i,
  },
  {
    label: 'mould',
    kind: 'unit',
    category: 'mould_damp',
    re: /\b(mou?ld|damp|schimmel|feucht|muffa|umidit.|moisissure)\b/i,
  },
  {
    label: 'pests',
    kind: 'unit',
    category: 'pests',
    re: /\b(bed ?bugs?|bugs|bites|insects?|cockroach(?:es)?|mice|mouse|rats?|wanzen|bettwanzen|kakerlaken?|m.use|cimici|scarafagg[io]|punaises?|cafards?)\b/i,
  },
  {
    label: 'noise',
    kind: 'unit',
    category: 'noise',
    re: /\b(noise|noisy|police|lärm|polizei|ruhest.rung|rumore|polizia|bruit)\b/i,
  },
  {
    label: 'parking',
    kind: 'service',
    category: 'parking',
    re: /\b(parking|garage|car park|parkplatz|tiefgarage|parcheggio|stationnement)\b/i,
    request: true,
  },
  {
    label: 'travel cot',
    kind: 'service',
    category: 'item_request',
    re: /\b(travel cot|cot|crib|baby ?bed|babybett|reisebett|lettino|lit parapluie)\b/i,
    request: true,
  },
  {
    label: 'high chair',
    kind: 'service',
    category: 'item_request',
    re: /\b(high ?chair|hochstuhl|seggiolone|chaise haute)\b/i,
    request: true,
  },
  {
    label: 'linen',
    kind: 'service',
    category: 'item_request',
    re: /\b(towels?|sheets|blankets?|pillows?|handt.cher|bettw.sche|asciugamani|serviettes)\b/i,
    request: true,
  },
  {
    label: 'invoice',
    kind: 'reservation',
    category: 'other',
    re: /\b(invoices?|receipt|rechnung|fattura|facture)\b/i,
    request: true,
  },
  {
    label: 'pet',
    kind: 'reservation',
    category: 'other',
    re: /\b(dogs?|cats?|pets?|hund|katze|haustier(?:e)?|cane|gatto|chien|chat)\b/i,
    request: true,
  },
  {
    label: 'relocation',
    kind: 'reservation',
    category: 'relocation',
    re: /\b(hotel|another apartment|different apartment|move (?:us|to)|umziehen|andere wohnung|altro appartamento)\b/i,
    request: true,
  },
  {
    label: 'refund',
    kind: 'reservation',
    category: 'compensation',
    re: /\b(refund|money back|compensation|discount|reimburse|geld zur.ck|erstattung|entsch.digung|rimborso|remboursement)\b/i,
    request: true,
  },
  {
    label: 'cancellation',
    kind: 'reservation',
    category: 'stay_change',
    re: /\b(cancel(?:lation)?|stornieren|stornierung|annullare|annuler)\b/i,
    request: true,
  },
  {
    label: 'stay dates',
    kind: 'reservation',
    category: 'stay_change',
    re: /\b(late check-?out|early check-?in|check-?in early|stay (?:longer|until|one more)|leave later|one more (?:week|night)|extra nights?|another (?:week|night)|extend|bis \d{1,2} uhr bleiben|l.nger bleiben|bleiben|sp.ter auschecken|fr.her einchecken|verl.ngern|prolungare|drop (?:our|the) bags)\b/i,
    request: true,
  },
  {
    label: 'arrival',
    kind: 'reservation',
    category: 'access',
    re: /\b(arriv(?:e|al|ing)|land(?:ing)?|flight|delayed|ankunft|ankommen|versp.tet|arriv(?:o|iamo)|arriv.e)\b/i,
    request: true,
  },
];

/** Categories where a question is really a request to change something. */
const CHANGE_REQUESTS: ReadonlySet<ProblemCategory> = new Set([
  'stay_change',
  'relocation',
  'item_request',
  'parking',
]);

const SAFETY =
  /\b(gas|gasgeruch|fire|flames?|burning|carbon monoxide|kohlenmonoxid|feuer|brand(?:geruch)?|fumo|fuoco|incendio|fum.e|feu|sparks?|funken|flood(?:ing)?|wasserrohrbruch|rohrbruch|allagament\w*|inondation|electric shock|stromschlag)\b|(?<![A-Za-zÄÖÜäöüß])(?:ü|ue)berschwemm[A-Za-zÄÖÜäöüß]*|\bsmoke\b(?! (?:alarm|detector))/i;

const SYMPTOMS: readonly (readonly [RegExp, string])[] = [
  [/\bgas\b|gasgeruch|odore di gas|odeur de gaz/i, 'gas smell'],
  [
    /\b(fire|flames?|feuer|fuoco|incendio|feu)\b|\bsmoke\b(?! (?:alarm|detector))/i,
    'fire or smoke',
  ],
  [
    /\b(no|kein(?:e|en)?|niente|senza|pas d')\s+(hot water|warm ?wasser|hei(?:ß|ss)es wasser|acqua calda|eau chaude)|\bcold shower|kalte dusche|doccia fredda|douche froide|shower is cold/i,
    'no hot water',
  ],
  [
    /\b(no heat(?:ing)?|cold|colder|freezing|kalt|k(?:ä|ae|.)lter|eiskalt|freddo|froid|only warms|not (?:warm )?enough|nicht genug|non basta)\b/i,
    'insufficient heat',
  ],
  [/\b(beep(?:s|ing)?|chirp(?:s|ing)?|piep(?:t|en|st)?|bip(?:e|pe)?)\b/i, 'beeping'],
  [
    /\b(leak(?:s|ing)?|drip(?:s|ping)?|leck(?:s|t|age)?|wasserrohrbruch|rohrbruch|tropft|undicht|perde|allagament\w*|fuit|fuite|inondation|flood(?:ing)?)\b|(?<![A-Za-zÄÖÜäöüß])(?:ü|ue)berschwemm[A-Za-zÄÖÜäöüß]*/i,
    'leaking',
  ],
  [/\b(blocked|clogged|verstopft|intasat[oa]|bouch.)\b/i, 'blocked'],
  [/\b(slow|langsam|lento|lent)\b/i, 'slow'],
  [
    /\b(locked out|can'?t get in|cannot get in|ausgesperrt|komme nicht rein|chiuso fuori|enferm. dehors)\b/i,
    'locked out',
  ],
  [
    /\b(won'?t (?:open|unlock)|cannot (?:open|unlock)|can'?t (?:open|unlock)|does(?:n'?t| not) (?:open|unlock)|jammed|stuck|(?:blinking|flashing|linking)(?:\s+red)?|geht nicht auf|l(?:ä|ae)sst sich nicht (?:ö|oe)ffnen|klemmt|steckt fest|blinkt(?:\s+rot)?|non si apre|ne s'ouvre pas)\b/i,
    'jammed or unresponsive',
  ],
  [/\b(bites?|stiche|punture|piq.res)\b/i, 'bites'],
  [/\b(bugs|insects?|wanzen|cimici|punaises)\b/i, 'insects seen'],
  [/\b(mou?ld|schimmel|muffa|moisissure)\b/i, 'mould visible'],
  [/\b(noise|loud|police|lärm|polizei|rumore|polizia|bruit)\b/i, 'noise complaint'],
  [/\b(dirty|not clean|schmutzig|dreckig|sporco|sale)\b/i, 'not clean'],
  [
    /\b(not working|doesn'?t work|does not work|don'?t work|isn'?t working|won'?t (?:work|start|turn on)|stopped working|broken|dead|is down|still down|went down|went out|no signal|no connection|not connecting|can'?t connect|cannot connect|unable to connect|nothing works|stromausfall|blackout|power (?:outage|cut)|kaputt|defekt|funktioniert nicht|geht nicht|ausgefallen|non funziona|rott[oa]|guast[oa]|ne marche pas|ne fonctionne pas|en panne|cass.e?)\b|\b(?:kein(?:e|en|er)?|no)\s+(?:wi-?fi|wlan|internet|strom|power|electricity|wasser|water|heizung|heat(?:ing)?|empfang)\b|\bis\s+(?:the\s+|our\s+|my\s+)?(?:wi-?fi|wlan|internet|heating|power)\s+down\b/i,
    'not working',
  ],
  [/\bstill nothing\b|\bnoch (?:immer )?nichts\b|\bancora niente\b/i, 'not working'],
  [/\b(doesn'?t|don'?t|isn'?t|won'?t|does not|is not)\s*[.!?]*$/i, 'not working'],
];

const RESOLVED =
  /\b(is back|are back|back (?:on|again)|works again|working again|works now|working now|is working(?: now)?|fixed|repaired|sorted|resolved|all good now|funktioniert (?:wieder|jetzt)|geht wieder|wieder da|ist wieder|l.uft wieder|funziona (?:di nuovo|ora|adesso)|. tornat[oa]|marche . nouveau|refonctionne|fonctionne . nouveau)\b/i;
const NEGATED_RESOLVED =
  /\b(not|isn'?t|aren'?t|doesn'?t|don'?t|won'?t|never|no longer|nicht|kein|non|pas|plus|noch nicht|not yet)\b[^,.;!?]{0,20}\b(back|working(?: again| now)?|works?(?: again| now)?|fixed|repaired|sorted|resolved|all good|funktioniert|geht|l.uft|wieder|funziona|di nuovo|tornat[oa]|marche|fonctionne|refonctionne)\b/i;
const STILL =
  /\b(still|again|keeps?|noch|immer noch|wieder nicht|ancora|toujours|encore|continues?)\b/i;
const ASK_STATUS =
  /\b(any (?:news|update)s?|what'?s the status|status update|could you confirm|can you confirm|gibt es (?:neuigkeiten|news)|schon was neues|neuigkeiten|novit.|aggiornament[oi]|des nouvelles|no answer yet|still waiting|warte(?:n)? noch|keine antwort)\b/i;
const REQUEST_HUMAN =
  /\b((?:speak|talk) (?:to|with) (?:a |an )?(?:human|person|someone|manager|real person)|call me(?: back)?|ruf(?:en sie)? mich an|mit einem menschen|parlare con (?:una persona|un operatore)|un humain)\b/i;
const COMPLAINT =
  /\b(unacceptable|rude|terrible|disappointed|review|complain(?:t)?|beschwerde|unversch.mt|bewertung|inaccettabile|recensione|inacceptable|d.çu)\b/i;
const THANKS = /\b(thanks?|thank you|danke|grazie|merci|gracias)\b/i;
const GREETING =
  /^\s*(hi|hello|hey|hallo|guten (?:tag|morgen|abend)|buongiorno|buonasera|ciao|bonjour|salve|hola)\b/i;
const POSITIVE =
  /\b(great|super|fast|lovely|perfect|all good|everything is (?:fine|great)|wunderbar|toll|perfetto|bellissim[oa])\b/i;
const QUESTION_START =
  /^\s*(can|could|may|do|does|is|are|where|how|what|when|why|which|would|will|darf|d.rfen|k.nnen|kann|gibt es|wo|wie|was|wann|.?e sarebbe|sarebbe|.? possibile|avete|c'.|posso|possiamo|dove|come|est-ce|pouvons|puis-je|o.)\b/i;
const VULNERABLE =
  /\b(baby|infant|toddler|newborn|child(?:ren)?|kids?|son|daughter|pregnant|elderly|asthma(?:tic)?|wheelchair|kind(?:er)?|kleinkind|sohn|tochter|schwanger|bambin[oa]|figli[oa]|neonato|enfant|b.b.)\b|\b\d+\s*(?:-\s*)?(?:year|month|jahre?|monate?|mesi|anni|mois|ans)\s*(?:-\s*)?old\b/i;
const SINCE =
  /\b(since (?:last night|this morning|yesterday|\d{1,2}(?::\d{2})?(?: ?[ap]m)?|the morning|we arrived)|seit (?:gestern|heute morgen|der nacht|\d{1,2} uhr)|da ieri|dalla notte|depuis (?:hier|ce matin))\b/i;
const ROOMS: readonly (readonly [RegExp, string])[] = [
  [/\b(kids'? room|children'?s room|kinderzimmer|cameretta)\b/i, 'children’s room'],
  [/\b(bedroom|schlafzimmer|camera da letto|chambre)\b/i, 'bedroom'],
  [/\b(living room|lounge|wohnzimmer|soggiorno|salon)\b/i, 'living room'],
  [/\b(kitchen|k.che|cucina|cuisine)\b/i, 'kitchen'],
  [/\b(bathroom|badezimmer|bagno|salle de bain)\b/i, 'bathroom'],
  [/\b(hallway|corridor|flur|corridoio|couloir)\b/i, 'hallway'],
];

const LANG_HINTS: readonly (readonly [string, RegExp])[] = [
  [
    'de',
    /\b(der|die|das|und|ist|nicht|wir|ich|k.nnen|bitte|danke|hallo|noch|wieder|kein|mit|oder|bis|uhr|falls|m.chte)\b/gi,
  ],
  [
    'it',
    /\b(il|che|non|per|una|sono|grazie|anche|possibile|avete|ciao|buongiorno|sarebbe|arriviamo|nostra)\b/gi,
  ],
  ['fr', /\b(les|est|pas|nous|je|merci|bonjour|avec|pour|vous|nous)\b/gi],
  ['es', /\b(los|las|gracias|hola|para|con|estamos|tenemos)\b/gi],
  ['en', /\b(the|is|and|not|we|i|please|thanks|hi|still|can|you|our|my|any|it|of|but)\b/gi],
];

export const detectLanguage = (text: string, hint: string | null): string => {
  let best: string | null = null;
  let bestScore = 0;
  for (const [lang, re] of LANG_HINTS) {
    const score = text.match(re)?.length ?? 0;
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  return best ?? hint ?? 'en';
};

/** Sentences, then sub-clauses on contrastive / additive conjunctions. */
export const splitClauses = (text: string): { text: string; question: boolean }[] => {
  const sentences = text.match(/[^.!?;\n]+[.!?;]*/g) ?? [text];
  const out: { text: string; question: boolean }[] = [];
  for (const sentence of sentences) {
    const question = sentence.trim().endsWith('?');
    const parts = sentence
      .split(
        /,?\s+\b(?:but|however|although|while|whereas|aber|jedoch|doch|ma|per[oò]|invece|mais|pero)\b\s+|,\s*\b(?:and|und|e|et|y)\b\s+|\s+\b(?:and|und|et|e)\b\s+(?=(?:the|my|our|there|it|also|now|what|when|where|how|which|who|der|die|das|es|auch|wann|wo|wie|was|il|la|le|lo|anche|c'|unser[e]?)\b)/i,
      )
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    for (const p of parts) out.push({ text: p, question });
  }
  return out;
};

const firstMatch = (table: readonly (readonly [RegExp, string])[], text: string) =>
  table.find(([re]) => re.test(text))?.[1] ?? null;

export interface RulesInterpretContext {
  /** Object of the case the turn is about (inherit when a clause names no object). */
  readonly fallbackObject: {
    readonly category: ProblemCategory;
    readonly label: string | null;
    readonly kind: z.infer<typeof ObjectKindSchema>;
  } | null;
  readonly languageHint: string | null;
  /** The case already knows about vulnerable guests (children, asthma, ...). */
  readonly vulnerableHint?: boolean;
}

/** rules@1 turn interpretation. Pure and deterministic. */
export const interpretTurnRules = (
  text: string,
  rctx: RulesInterpretContext,
): TurnInterpretationOutput => {
  const problems: ProblemMention[] = [];
  const intents: TurnIntent[] = [];
  const vulnerable = VULNERABLE.test(text) || rctx.vulnerableHint === true;
  const inherited = new Set<string>();
  const since = SINCE.exec(text)?.[0] ?? null;
  const add = (kind: IntentKind, problemRef: string | null, t: string) => {
    if (!intents.some((i) => i.kind === kind && i.problemRef === problemRef)) {
      intents.push({ kind, problemRef, text: t.slice(0, 500) });
    }
  };
  const clauses = splitClauses(text);
  clauses.forEach((clause, index) => {
    const t = clause.text;
    if (index === 0 && GREETING.test(t)) add('greeting', null, t);
    if (THANKS.test(t)) add('thanks', null, t);
    if (ASK_STATUS.test(t)) add('ask_status', null, t);
    if (REQUEST_HUMAN.test(t)) add('request_human', null, t);
    if (COMPLAINT.test(t)) add('complaint', null, t);

    let objects = OBJECTS.filter((o) => o.re.test(t));
    if (objects.some((o) => o.category === 'access' && o.label !== 'arrival')) {
      objects = objects.filter((o) => o.label !== 'arrival');
    }
    if (
      objects.some((o) => o.category === 'equipment') &&
      !/\b(locks?|nuki|keypad|intercom|buzzer|code|keys?|schloss|schl(?:ü|ue|.)ssel)\b/i.test(t)
    ) {
      objects = objects.filter((o) => o.label !== 'door lock');
    }
    if (objects.some((o) => o.label === 'toilet') && objects.some((o) => o.label === 'plumbing')) {
      objects = objects.filter((o) => o.label !== 'plumbing');
    }
    if (objects.some((o) => o.label === 'smoke detector')) {
      objects = objects.filter((o) => o.label !== 'smoke detector' || !SAFETY.test(t));
    }
    const safety = SAFETY.test(t);
    const symptom = firstMatch(SYMPTOMS, t);
    const resolved = !safety && symptom === null && RESOLVED.test(t) && !NEGATED_RESOLVED.test(t);
    const still = !resolved && (STILL.test(t) || (symptom === null && NEGATED_RESOLVED.test(t)));
    const negative = symptom !== null || safety;
    const positiveOnly = POSITIVE.test(t) && !negative && !resolved && !NEGATED_RESOLVED.test(t);

    if (objects.length === 0) {
      const fb = rctx.fallbackObject;
      if (safety) {
        objects = [
          {
            label: symptom === 'gas smell' ? 'gas' : 'unit',
            kind: 'unit' as const,
            category: 'safety' as const,
            re: /$^/,
          },
        ];
      } else if ((negative || still) && fb) {
        objects = [
          {
            label: fb.label ?? fb.category,
            kind: fb.kind,
            category: fb.category,
            re: /$^/,
            inherited: true,
          },
        ];
      } else if (symptom === 'insufficient heat') {
        objects = [
          {
            label: 'heating',
            kind: 'building_system' as const,
            category: 'heating_hot_water' as const,
            re: /$^/,
            inherited: true,
          },
        ];
      } else if (symptom === 'no hot water') {
        objects = [
          {
            label: 'hot water',
            kind: 'building_system' as const,
            category: 'heating_hot_water' as const,
            re: /$^/,
            inherited: true,
          },
        ];
      } else if (symptom === 'leaking') {
        objects = [
          {
            label: 'plumbing',
            kind: 'building_system' as const,
            category: 'water' as const,
            re: /$^/,
            inherited: true,
          },
        ];
      } else if (symptom === 'locked out' || symptom === 'jammed or unresponsive') {
        objects = [
          {
            label: 'door lock',
            kind: 'device' as const,
            category: 'access' as const,
            re: /$^/,
            inherited: true,
          },
        ];
      }
    }

    const withoutGreeting = t.replace(
      /^\s*(?:hi|hello|hey|hallo|guten (?:tag|morgen|abend)|buongiorno|buonasera|ciao|bonjour|salve|hola)\b[,!.\s]*/i,
      '',
    );
    const isParkingInfoQuestion =
      (clause.question ||
        /^\s*(where|what|how|wo|was|wie|dove|come|o[uù])\b/i.test(withoutGreeting)) &&
      !/\b(book|reserve|add|rent|need a|want a|buchen|reservieren|prenotare|r[ée]server)\b/i.test(
        t,
      );
    const hasOperationalRequest = objects.some((o) =>
      o.category === 'parking' ||
      (o.category === 'item_request' && /^\s*(?:where|wo|dove|o[uù])\b/i.test(withoutGreeting))
        ? !isParkingInfoQuestion
        : Boolean(o.request) || CHANGE_REQUESTS.has(o.category),
    );
    if (
      !negative &&
      !resolved &&
      !still &&
      !ASK_STATUS.test(t) &&
      !REQUEST_HUMAN.test(t) &&
      QUESTION_START.test(withoutGreeting) &&
      !hasOperationalRequest
    ) {
      add('ask_question', null, t);
      return;
    }

    for (const o of objects) {
      let status: MentionStatus | null = null;
      if (resolved) status = 'resolved';
      else if (still && (negative || !o.request)) status = 'still_broken';
      else if (negative) status = 'reported';
      else if (o.request || clause.question) status = 'requested';
      if (status === null || (positiveOnly && status !== 'requested')) continue;
      const category = safety ? 'safety' : o.category;
      const same = problems.find(
        (p) =>
          p.object.label === o.label ||
          ((o.inherited === true || inherited.has(p.ref)) && p.category === category),
      );
      if (same) {
        if (inherited.has(same.ref) && !o.inherited) {
          same.object = { kind: o.kind, label: o.label };
          inherited.delete(same.ref);
        }
        continue;
      }
      const objSymptom = safety
        ? (firstMatch(SYMPTOMS.slice(0, 2), t) ?? 'safety risk')
        : (symptom ??
          (status === 'requested'
            ? 'request'
            : status === 'resolved'
              ? 'reported fixed'
              : `${o.label} issue`));
      const ref = `p${problems.length + 1}`;
      if (o.inherited) inherited.add(ref);
      problems.push({
        ref,
        category,
        object: { kind: o.kind, label: o.label },
        room: firstMatch(ROOMS, t),
        symptom: objSymptom,
        status,
        since,
        safetyRisk: safety,
        vulnerableGuests: vulnerable,
        quote: t.slice(0, 500),
      });
      const kind: IntentKind =
        status === 'resolved'
          ? 'report_fixed'
          : status === 'still_broken'
            ? 'report_still_broken'
            : status === 'reported'
              ? 'report_problem'
              : o.category === 'compensation'
                ? 'request_compensation'
                : clause.question && !CHANGE_REQUESTS.has(o.category)
                  ? 'ask_question'
                  : 'request_change';
      add(kind, ref, t);
    }
    if (
      (clause.question || /^\s*(where|how|what|when|why|which|wo|wie|was|wann)\b/i.test(t)) &&
      objects.length === 0 &&
      !ASK_STATUS.test(t) &&
      !REQUEST_HUMAN.test(t) &&
      QUESTION_START.test(withoutGreeting)
    ) {
      add('ask_question', null, t);
    }
  });
  if (intents.length === 0) add(text.trim().length > 0 ? 'provide_info' : 'other', null, text);

  const urgency: Urgency = problems.some((p) => p.safetyRisk)
    ? 'emergency'
    : problems.some(
          (p) =>
            p.status !== 'resolved' &&
            p.status !== 'requested' &&
            (p.symptom === 'locked out' ||
              p.symptom === 'jammed or unresponsive' ||
              p.category === 'pests' ||
              (p.vulnerableGuests &&
                ['heating_hot_water', 'mould_damp', 'power', 'water'].includes(p.category))),
        )
      ? 'high'
      : problems.some((p) => p.status === 'reported' || p.status === 'still_broken')
        ? 'normal'
        : 'low';
  return TurnInterpretationOutputSchema.parse({
    problems,
    intents,
    language: detectLanguage(text, rctx.languageHint),
    urgency,
  });
};
