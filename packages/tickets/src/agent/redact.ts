/**
 * Free text shown to staff in read models (cards, building views) comes partly from outside.
 * The redactor lives in the core (core/redact.ts), which also cleans text before it becomes an
 * event; re-exported here for the agent code.
 */
export { guestNamesOf, redactText } from '../core/redact.js';
