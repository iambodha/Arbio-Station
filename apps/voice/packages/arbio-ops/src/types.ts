import type {
  BuildingOccupancy,
  ConflictWarning,
  ProactiveSignal,
  Team,
  UrgencyLevel
} from '@arbio-station/voice-contracts';

export type Audience = 'guest' | 'staff';

// ---- Raw fixture schemas matching fixtures/arbio_data/*.json ----

export interface ArbioMeta {
  snapshotAt: string;
  timezone: string;
  organisationId: string;
  note?: string;
  counts?: Record<string, unknown>;
}

export interface NearbyItem {
  title: string;
  description: string;
  urls?: string[];
  images?: string[];
  type: string;
  subType?: string | null;
}

export interface OperationalFaq {
  title: string;
  description: string;
  category?: string;
}

export interface OperationalInfo {
  notes: string | null;
  faqs?: OperationalFaq[];
  checkInHints?: string | null;
  legacyIds?: unknown;
}

export interface AddressInfo {
  country: string;
  state?: string;
  city: string;
  street: string;
  houseNumber: string;
  zipCode: string;
  geoLocation?: { lat: number; lng: number } | null;
  fullAddress: string;
  publicAddress: string;
}

export interface FeeInfo {
  name: string;
  amount: number;
  currency: string;
  type: string;
}

export interface PointOfContact {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  type: string;
}

export interface AccessMethod {
  resourceId: string;
  type: string;
  instructions: string;
}

export interface CheckInStepLock {
  type: string;
  classification: string;
  provider: string | null;
  externalId: string | null;
  smartLockResourceId: string | null;
  brand: string | null;
  subtype: string | null;
  solution: string | null;
  defaultCode: string | null;
  storageType: string | null;
  storageBrand: string | null;
  isVisible: boolean;
  additionalInfo: string | null;
}

export interface CheckInStep {
  resourceId: string;
  order: number;
  name: string;
  description: string | null;
  accessPoint: string;
  accessMethods: AccessMethod[];
  lock: CheckInStepLock | null;
  additionalInfo: string | null;
  images?: string[];
  videoUrl?: string | null;
}

export interface ParkingInfo {
  instructions: string;
  video?: string | null;
  numberOfSpaces?: number;
  parkingIncluded?: boolean;
}

export interface AccessInfo {
  parking?: ParkingInfo | null;
  checkInSteps?: CheckInStep[];
  accessGroupExternalId?: string | null;
}

export interface NamedInstruction {
  name: string;
  description: string;
}

export interface GarbageDisposalInfo {
  collectionSchedule?: string;
  wasteSeparationInfo?: string;
  trashLocationInstructions?: NamedInstruction[];
  trashLocationVideo?: string | null;
}

export interface HouseRules {
  checkOutTime?: string;
  serviceRestrictions?: unknown;
  checkOutInstructions?: NamedInstruction[];
  garbageDisposal?: GarbageDisposalInfo | null;
  fireSafetyInstructions?: NamedInstruction[];
  firstAidInstructions?: NamedInstruction[];
}

export interface WifiDetails {
  ssid: string;
  password: string;
  routerLocation?: string | null;
  instructions?: string | null;
}

export interface CityRecord {
  resourceId: string;
  layer: 'city';
  pmsId: string;
  idReference: string;
  parent: null;
  city: string;
  country: string;
  nearby?: NearbyItem[];
  operationalInfo?: OperationalInfo;
}

export interface PropertyRecord {
  resourceId: string;
  layer: 'property';
  pmsId: string;
  idReference: string;
  parent: string;
  sku?: string;
  profile: {
    name: string;
    headline?: string;
    description?: string;
    address: AddressInfo;
    smartLockCompatible?: boolean;
    fees?: FeeInfo[];
  };
  accessInfo?: AccessInfo;
  houseRules?: HouseRules | null;
  nearby?: NearbyItem[];
  pointOfContacts?: PointOfContact[];
  operationalInfo?: OperationalInfo;
  customFieldValues?: Record<string, unknown>;
}

export interface BuildingElevatorInfo {
  available?: boolean;
  instructions?: string;
}

export interface BuildingRecord {
  resourceId: string;
  layer: 'building';
  pmsId: string;
  idReference: string;
  parent: string;
  profile?: {
    wifiDetails?: WifiDetails | null;
    address?: AddressInfo | null;
    smartLockCompatible?: boolean;
    photos?: unknown[];
  };
  accessInfo?: AccessInfo;
  nearby?: NearbyItem[];
  otherDetails?: {
    elevator?: BuildingElevatorInfo;
    [key: string]: unknown;
  } | null;
  operationalInfo?: OperationalInfo;
}

export type PropertyLayerRecord = CityRecord | PropertyRecord | BuildingRecord;

export interface UnitBed {
  name: string;
  type: string;
  size?: { width: number; length: number };
}

export interface UnitRoom {
  name: string;
  type?: string;
}

export interface UnitFacilities {
  storage?: string | null;
  trash?: string | null;
  parking?: string | null;
  laundry?: string | null;
}

export interface UnitTechnical {
  heating?: string | null;
  boiler?: string | null;
  water?: string | null;
  electrical?: string | null;
}

export interface EquipmentOrAmenity {
  resourceId: string;
  type: string;
  name: string;
  description: string | null;
  instructions: NamedInstruction[];
  location: string | null;
  brand: string | null;
  model: string | null;
  status: string;
  statusNote: string | null;
  availabilityType: string;
  isOnDemand: boolean;
  notes: string | null;
  fields?: Record<string, unknown>;
  suppressed?: boolean;
}

export interface UnitRecord {
  resourceId: string;
  layer: 'unit';
  pmsId: string;
  idReference: string;
  parent: string;
  sku: string;
  category: string | null;
  listingType: string;
  maxOccupancy: number;
  bedrooms: number;
  bathrooms: number;
  balconies: number;
  avgRating: number | null;
  minNights: number;
  maxNights: number;
  maxChildrenAllowed: number;
  maxInfantsAllowed: number;
  maxPetsAllowed: number;
  profile: {
    name: string;
    headline?: string;
    description?: string;
    unitNumber: string;
    unitType: string;
    area: number;
    floor: number;
    viewType?: string;
    locationInBuilding: string;
    beds?: UnitBed[];
    rooms?: UnitRoom[];
    facilities?: UnitFacilities;
    technical?: UnitTechnical;
    wifiDetails?: WifiDetails | null;
    fees?: FeeInfo[];
  };
  nearby?: NearbyItem[];
  pointOfContacts?: PointOfContact[];
  otherDetails?: Record<string, unknown> | null;
  operationalInfo?: OperationalInfo;
  accessInfo?: AccessInfo;
  equipmentAndAmenities?: EquipmentOrAmenity[];
  links?: unknown[];
  houseRules?: HouseRules | null;
  customFieldValues?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationGuestComposition {
  numberOfGuests: number;
  adults: number;
  children: number;
  infants: number;
  pets: number;
}

export interface ReservationRecord {
  resourceId: string;
  isCurrent: boolean;
  externalId: string;
  unitResourceId: string;
  organisationId: string;
  userResourceId: string | null;
  sourcePms: string;
  sourceConnectionId: string;
  channelName: string;
  channelId: number;
  channelReservationId: string;
  listingName: string;
  lifecycleState: string;
  paymentState: string;
  reservationCreatedAt: string;
  arrivalDate: string;
  departureDate: string;
  checkInTime: string;
  checkOutTime: string;
  totalPrice: number;
  totalPaid: number;
  guest: {
    firstName: string;
    lastName: string;
    fullName: string;
    email: string;
    phone: string;
    reservationPagePhone: string | null;
    country: string;
    city: string | null;
    address: string | null;
    zipCode: string | null;
    composition: ReservationGuestComposition;
    identity?: Record<string, unknown>;
    trip?: {
      purposeOfTravel?: string | null;
      estimatedArrivalTime?: string | null;
      estimatedDepartureTime?: string | null;
    };
    preferredLanguage: string;
  };
  pricing?: {
    accommodation?: number;
    nightlyRate?: number;
    taxAmount?: number;
    cleaningFee?: number;
    securityDepositFee?: number;
    currency?: string;
    couponCode?: string | null;
    extras?: unknown[];
    channelPricing?: { commissionAmount?: number };
  };
  operationalData?: {
    guestNotes?: string | null;
    invoiceTo?: string | null;
  };
  cancellationPolicy?: string;
}

export interface KnowledgeLink {
  resourceType: 'city' | 'property' | 'building' | 'unit' | string;
  resourceId: string;
  linkMode: 'include' | 'exclude' | string;
}

export interface KnowledgeRecord {
  resourceId: string;
  status: string;
  aiEligible: boolean;
  latestRevision: {
    revision: number;
    title: string;
    summary: string | null;
    tags: string[];
    bodyMarkdown: string;
    createdAt: string;
    createdBy: string;
  };
  links: KnowledgeLink[];
}

export interface EmailRecord {
  id: string;
  receivedAt: string;
  from: { name: string; email: string };
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  attachments: string[];
  read: boolean;
  mailbox: string;
}

export interface SmartLockDevice {
  resourceId: string;
  provider: string;
  externalId: string;
  name: string;
  type: string;
  deviceKind: string;
  hasKeypad: boolean;
  status: string;
  batteryLevel: number | null;
  lockState: string | null;
  lastSeenAt: string;
}

export interface SmartLockAccessCode {
  resourceId: string;
  smartLockResourceId: string;
  reservationResourceId: string;
  code: string;
  validFrom: string;
  validUntil: string;
  status: string;
}

export interface SmartLocksDataset {
  devices: SmartLockDevice[];
  accessCodes: SmartLockAccessCode[];
}

export interface CleaningRepairJob {
  jobId: number;
  listingExternalId: string;
  unitResourceId: string;
  reservationResourceId: string | null;
  name: string;
  department: string;
  status: string;
  statusName: string;
  scheduledDate: string | null;
  scheduledTime: string | null;
  finishedAt: string | null;
  assignees: string[];
  notes: string | null;
}

export interface PersonContact {
  type: string;
  value: string;
}

export interface PersonRecord {
  _id: string;
  type: 'Team' | 'Employee' | 'Technician' | 'Cleaner' | 'Owner' | 'Tool' | 'System' | string;
  name: string;
  description: string;
  parent: string | null;
  attributes: {
    city?: string;
    availability?: string;
    languages?: string[];
    company?: string;
    [key: string]: unknown;
  };
  contacts: PersonContact[];
  status: string;
}

export interface SituationEvent {
  at: string;
  kind: string;
  by: string;
  text: string;
  refs: Record<string, unknown>;
}

export interface SituationRecord {
  id: string;
  title: string;
  whatIsGoingOn: string;
  refs: {
    unitResourceIds?: string[];
    reservationResourceIds?: string[];
    [key: string]: unknown;
  };
  whatCanStillHappen: SituationEvent[];
}

export interface ConversationAttachment {
  type: string;
  description?: string;
  url?: string;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  externalId?: string;
  body: string;
  isIncoming: boolean;
  isSeen: boolean;
  status: string;
  communicationType: string;
  sentViaChannelManager: boolean;
  isAutomation: boolean;
  date: string;
  attachments: ConversationAttachment[];
  sentBy: string | null;
}

export interface ConversationRecord {
  id: string;
  source: string;
  externalId: string;
  externalReservationId: number;
  reservationResourceId: string;
  listingId: number;
  type: string;
  recipientEmail: string;
  recipientName: string;
  hostEmail: string;
  guestEmail: string;
  hasUnreadMessages: boolean;
  messageSentOn: string | null;
  messageReceivedOn: string | null;
  latestActivityAt: string;
  organisationId: string;
  messages: ConversationMessage[];
}

export interface ArbioDataset {
  meta: ArbioMeta;
  properties: PropertyLayerRecord[];
  units: UnitRecord[];
  reservations: ReservationRecord[];
  knowledge: KnowledgeRecord[];
  emails: EmailRecord[];
  smartLocks: SmartLocksDataset;
  jobs: CleaningRepairJob[];
  people: PersonRecord[];
  situations: SituationRecord[];
  conversations: ConversationRecord[];
}

// ---- Operational Domain Models ----

export interface UnitHierarchy {
  city: CityRecord;
  property: PropertyRecord;
  building: BuildingRecord;
  unit: UnitRecord;
  buildingName: string;
  propertyName: string;
}

export interface OwnerConstraint {
  ownerName: string;
  contactPerson?: string;
  email?: string;
  phone?: string;
  repairApprovalThresholdEur?: number;
  requiresPreWorkConsent: boolean;
  summary: string;
  source: string;
}

export interface GuestKnowledgeArticle {
  resourceId: string;
  title: string;
  body: string;
  tags: string[];
  layer: 'city' | 'property' | 'building' | 'unit' | 'global';
  relevanceScore?: number;
}

export interface StaffKnowledgeArticle extends GuestKnowledgeArticle {
  aiEligible: boolean;
  revision: number;
  createdAt: string;
  supersededByConflict: boolean;
}

export interface GuestAccessStep {
  order: number;
  name: string;
  accessPoint: string;
  instructions: string[];
}

export interface GuestEquipmentItem {
  name: string;
  location: string | null;
  status: string;
  instructions: NamedInstruction[];
}

export interface GuestUnitContext {
  audience: 'guest';
  unitId: string;
  unitName: string;
  unitNumber: string;
  propertyName: string;
  buildingName: string;
  city: string;
  country: string;
  address: {
    fullAddress: string;
    publicAddress: string;
    street: string;
    houseNumber: string;
    zipCode: string;
    city: string;
  };
  locationInBuilding: string;
  floor: number;
  areaSqm: number;
  maxOccupancy: number;
  bedrooms: number;
  bathrooms: number;
  petsAllowed: boolean;
  maxPetsAllowed: number;
  checkInTime: string;
  checkOutTime: string;
  wifi: {
    ssid: string;
    password: string;
    routerLocation?: string;
    instructions?: string;
    source: string;
  } | null;
  accessSteps: GuestAccessStep[];
  houseRules: {
    checkOutTime: string;
    quietHours?: string;
    petsPolicy: string;
    checkOutInstructions: NamedInstruction[];
    garbageDisposal?: {
      wasteSeparationInfo?: string;
      trashLocation?: string;
    };
    fireSafety: NamedInstruction[];
    firstAid: NamedInstruction[];
  };
  facilities: {
    trash?: string;
    parking?: string;
    laundry?: string;
    storage?: string;
    elevator?: string;
  };
  equipment: GuestEquipmentItem[];
  technicalGuidance: {
    heating?: string;
    boiler?: string;
    electrical?: string;
    faqs: Array<{ title: string; description: string }>;
  };
  nearby: Array<{ title: string; description: string; type: string }>;
  cityNotes?: string;
  knowledgeArticles: GuestKnowledgeArticle[];
}

export interface StaffUnitContext {
  audience: 'staff';
  unitId: string;
  unitName: string;
  unitNumber: string;
  propertyId: string;
  propertyName: string;
  buildingId: string;
  buildingName: string;
  cityId: string;
  city: string;
  country: string;
  hierarchy: UnitHierarchy;
  guestSafeSummary: GuestUnitContext;
  wifi: GuestUnitContext['wifi'];
  operationalNotes: {
    city: string | null;
    property: string | null;
    building: string | null;
    unit: string | null;
  };
  pointOfContacts: PointOfContact[];
  ownerConstraints: OwnerConstraint[];
  smartLocks: SmartLockDevice[];
  emails: EmailRecord[];
  unreadEmails: EmailRecord[];
  openJobs: CleaningRepairJob[];
  recentJobs: CleaningRepairJob[];
  knowledgeArticles: StaffKnowledgeArticle[];
  conflictWarnings: ConflictWarning[];
  activeReservation: ReservationRecord | null;
  nextReservation: ReservationRecord | null;
  buildingOccupancy: BuildingOccupancy;
  situations: SituationRecord[];
  recentConversations: ConversationRecord[];
}

export type UnitContextResult = GuestUnitContext | StaffUnitContext;

export interface GuestStayStatus {
  audience: 'guest';
  unitId: string;
  unitName: string;
  asOf: string;
  hasActiveOrUpcomingReservation: boolean;
  reservation: {
    reservationId: string;
    guestFirstName: string;
    lifecycleState: string;
    arrivalDate: string;
    departureDate: string;
    checkInTime: string;
    checkOutTime: string;
    guestCount: number;
    pets: number;
    preferredLanguage: string;
  } | null;
  nextArrival: {
    arrivalDate: string;
    checkInTime: string;
    sameDayTurnover: boolean;
  } | null;
  openJobs: Array<{
    department: string;
    status: string;
    scheduledDate: string | null;
    scheduledTime: string | null;
  }>;
  accessCodeStatus: {
    hasSmartLock: boolean;
    status: 'active' | 'scheduled' | 'expired' | 'physical-key' | 'not-issued';
    code?: string;
    validFrom?: string;
    validUntil?: string;
    note: string;
  };
}

export interface StaffStayStatus {
  audience: 'staff';
  unitId: string;
  unitName: string;
  asOf: string;
  hasActiveOrUpcomingReservation: boolean;
  reservation: ReservationRecord | null;
  departingTodayReservation: ReservationRecord | null;
  nextArrival: {
    reservationId: string;
    guestFullName: string;
    arrivalDate: string;
    departureDate: string;
    checkInTime: string;
    guestCount: number;
    pets: number;
    sameDayTurnover: boolean;
  } | null;
  openJobs: CleaningRepairJob[];
  accessCodes: SmartLockAccessCode[];
  smartLockDevices: SmartLockDevice[];
  conflictWarnings: ConflictWarning[];
}

export type StayStatusResult = GuestStayStatus | StaffStayStatus;

export interface UnitSummary {
  unitId: string;
  idReference: string;
  name: string;
  city: string;
  buildingId: string;
  buildingName: string;
  propertyId: string;
  propertyName: string;
  maxOccupancy: number;
  maxPetsAllowed: number;
  activeReservationId: string | null;
  activeGuestFirstName: string | null;
  situationIds: string[];
  aliases: string[];
}

export interface OccupancyOptions {
  from?: string;
  to?: string;
  guestCount?: number;
  pets?: number;
  asOf?: string;
}

export type ShiftStatus = 'on-duty' | 'on-call' | 'off-shift' | 'unknown';

export interface RosterAssignee {
  personId?: string;
  name: string;
  team: Team;
  role: string;
  city?: string;
  shiftStatus: ShiftStatus;
  contactNote: string;
  languages: string[];
  email?: string;
  phone?: string;
}

export interface UnitConflictsEntry {
  unitId: string;
  conflicts: ConflictWarning[];
}

export type { BuildingOccupancy, ConflictWarning, ProactiveSignal, Team, UrgencyLevel };
