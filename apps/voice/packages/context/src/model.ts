import { z } from 'zod';
import type { KnowledgeDocument } from '@arbio-station/voice-contracts';

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 100;
export const MAX_EXTRACTED_TEXT_CHARS = 1_000_000;
export const MAX_SEARCH_QUERY_CHARS = 500;
export const MAX_SEARCH_RESULTS = 10;
export const MAX_EXCERPT_CHARS = 360;
export const MAX_STORE_RECORDS = 100;
export const MAX_STORE_SERIALIZED_BYTES = 32 * 1024 * 1024;

const isoDateTimeSchema = z.string().min(1).max(80).refine(value => !Number.isNaN(Date.parse(value)), 'expected an ISO-like date/time');
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const unitIdSchema = z.string().trim().min(1).max(80).regex(/^[a-z0-9](?:[a-z0-9_-]|\.(?!\.))*$/i, 'unitId may contain only letters, numbers, single dots, hyphen and underscore');
export const safeIdSchema = z.string().min(1).max(160).regex(/^[a-z0-9][a-z0-9_.#:-]*$/i, 'id contains unsafe path or control characters');
export const documentTitleSchema = z.string().trim().min(1).max(160);

export const disclosureClassificationSchema = z.enum([
  'general-guest-guidance',
  'authenticated-reservation-information',
  'display-only',
  'staff-private',
  'staff-private-precedent',
  'public-web'
]);
export type DisclosureClassification = z.infer<typeof disclosureClassificationSchema>;

export const disclosureSchema = z.object({
  classification: disclosureClassificationSchema,
  maySpeak: z.boolean(),
  mayDisplay: z.boolean(),
  staffPrivate: z.boolean()
}).strict();
export type Disclosure = z.infer<typeof disclosureSchema>;

export const localizedTextSchema = z.object({
  en: z.string().min(1).max(20_000).optional(),
  de: z.string().min(1).max(20_000).optional(),
  fr: z.string().min(1).max(20_000).optional(),
  it: z.string().min(1).max(20_000).optional()
}).strict().refine(
  value => value.en !== undefined || value.de !== undefined || value.fr !== undefined || value.it !== undefined,
  'at least one language is required'
);
export type LocalizedText = z.infer<typeof localizedTextSchema>;

export const historySemanticsSchema = z.object({
  precedentOnly: z.literal(true),
  notDiagnosis: z.literal(true),
  noGuestIdentity: z.literal(true),
  repairNotApprovedByPrecedent: z.literal(true)
}).strict();
export type HistorySemantics = z.infer<typeof historySemanticsSchema>;

export const sourceSectionSchema = z.object({
  id: safeIdSchema,
  page: z.number().int().min(1).max(MAX_PDF_PAGES),
  heading: z.string().min(1).max(240).optional(),
  text: z.string().max(100_000),
  localizedText: localizedTextSchema.optional(),
  keywords: z.array(z.string().min(1).max(80)).max(80).default([]),
  disclosure: disclosureSchema,
  publishable: z.boolean(),
  extraction: z.enum(['fixture', 'pdf-text', 'ocr-required'])
}).strict();
export type SourceSection = z.infer<typeof sourceSectionSchema>;

export const fixtureSectionSchema = z.object({
  id: safeIdSchema,
  page: z.number().int().min(1).max(MAX_PDF_PAGES),
  heading: localizedTextSchema,
  text: localizedTextSchema,
  keywords: z.array(z.string().min(1).max(80)).max(80).default([]),
  disclosure: disclosureSchema.optional()
}).strict();
export type FixtureSection = z.infer<typeof fixtureSectionSchema>;

export const fixtureDocumentSchema = z.object({
  id: safeIdSchema,
  title: documentTitleSchema,
  unitId: unitIdSchema,
  version: z.string().min(1).max(120),
  kind: z.enum(['house', 'history']),
  approved: z.boolean(),
  createdAt: isoDateTimeSchema,
  reviewedAt: isoDateTimeSchema.optional(),
  effectiveFrom: isoDateSchema.optional(),
  reviewDate: isoDateSchema.optional(),
  contentHash: z.string().min(8).max(128),
  disclosure: disclosureSchema,
  historySemantics: historySemanticsSchema.optional(),
  sections: z.array(fixtureSectionSchema).min(1).max(200)
}).strict();
export type FixtureDocument = z.infer<typeof fixtureDocumentSchema>;

export const fixtureFileSchema = z.object({
  fixtureVersion: z.literal(1),
  synthetic: z.literal(true),
  label: z.string().min(1).max(240),
  documents: z.array(fixtureDocumentSchema).min(1).max(50)
}).strict();
export type FixtureFile = z.infer<typeof fixtureFileSchema>;

export const documentDisclosureSchema = z.object({
  maySpeak: z.boolean(),
  mayDisplay: z.boolean()
}).strict();

export const knowledgeDocumentSchema = z.object({
  id: safeIdSchema,
  title: documentTitleSchema,
  unitId: unitIdSchema,
  version: z.string().min(1).max(120),
  kind: z.enum(['house', 'history']),
  pages: z.array(z.object({
    page: z.number().int().min(1).max(MAX_PDF_PAGES),
    text: z.string().max(100_000)
  }).strict()).max(MAX_PDF_PAGES),
  approved: z.boolean(),
  createdAt: isoDateTimeSchema,
  disclosure: documentDisclosureSchema.optional()
}).strict() satisfies z.ZodType<KnowledgeDocument>;

export const ingestionReportSchema = z.object({
  documentId: safeIdSchema,
  contentHash: z.string().min(16).max(128),
  extractor: z.literal('pdfjs-dist-text-only'),
  inputBytes: z.number().int().nonnegative().max(MAX_PDF_BYTES),
  pageCount: z.number().int().min(0).max(MAX_PDF_PAGES),
  textPages: z.array(z.number().int().min(1).max(MAX_PDF_PAGES)).max(MAX_PDF_PAGES),
  ocrRequiredPages: z.array(z.number().int().min(1).max(MAX_PDF_PAGES)).max(MAX_PDF_PAGES),
  unpublishedPages: z.array(z.number().int().min(1).max(MAX_PDF_PAGES)).max(MAX_PDF_PAGES),
  warnings: z.array(z.string().min(1).max(240)).max(100),
  reviewState: z.enum(['pending-operator-review', 'operator-approved', 'blocked-ocr-required']),
  approvedAt: isoDateTimeSchema.optional()
}).strict();
export type PdfIngestionReport = z.infer<typeof ingestionReportSchema>;

export const sourceRegistryEntrySchema = z.object({
  id: safeIdSchema,
  title: documentTitleSchema,
  unitId: unitIdSchema,
  version: z.string().min(1).max(120),
  kind: z.enum(['house', 'history']),
  approved: z.boolean(),
  createdAt: isoDateTimeSchema,
  reviewedAt: isoDateTimeSchema.optional(),
  effectiveFrom: isoDateSchema.optional(),
  reviewDate: isoDateSchema.optional(),
  contentHash: z.string().min(8).max(128),
  synthetic: z.boolean(),
  origin: z.enum(['fixture', 'pdf']),
  disclosure: disclosureSchema,
  historySemantics: historySemanticsSchema.optional(),
  pageCount: z.number().int().nonnegative().max(MAX_PDF_PAGES),
  sectionCount: z.number().int().nonnegative().max(500),
  ocrRequiredPages: z.array(z.number().int().min(1).max(MAX_PDF_PAGES)).max(MAX_PDF_PAGES),
  unpublishedPages: z.array(z.number().int().min(1).max(MAX_PDF_PAGES)).max(MAX_PDF_PAGES),
  status: z.enum(['active', 'pending-review', 'incomplete-extraction'])
}).strict();
export type SourceRegistryEntry = z.infer<typeof sourceRegistryEntrySchema>;

export const storedDocumentRecordSchema = z.object({
  document: knowledgeDocumentSchema,
  sections: z.array(sourceSectionSchema).max(500),
  registryEntry: sourceRegistryEntrySchema,
  ingestionReport: ingestionReportSchema
}).strict();
export type StoredDocumentRecord = z.infer<typeof storedDocumentRecordSchema>;

export const repositoryStoreSchema = z.object({
  schemaVersion: z.literal(1),
  records: z.array(storedDocumentRecordSchema).max(MAX_STORE_RECORDS)
}).strict();
export type RepositoryStore = z.infer<typeof repositoryStoreSchema>;

export const ingestPdfInputSchema = z.object({
  title: documentTitleSchema,
  unitId: unitIdSchema
}).strict();
export type IngestPdfInput = z.infer<typeof ingestPdfInputSchema>;
