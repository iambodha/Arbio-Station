# Brief S5 — Evidence-Layer Data Inventory & PostgreSQL Schema Proposal

- **Worktree**: `D:\Arbio-Station\.wt\survey-data` (detached at `origin/integration` `c3401bf`)
- **Scope**: Blueprint tasks `D-001`..`D-014`, `SEC-001`, `SEC-004`, `SEC-005`, `E-001` (read-only survey; no source files modified)
- **Dataset Snapshot**: `2026-11-28T10:00:00+01:00` (`Europe/Berlin`), `organisationId = 7f3c2a10-5b8e-4c61-9d2f-0a1b2c3d4e5f`

---

## 1. Dataset Inventory & Full Field Catalog

### 1.1 Master Inventory Summary Table

| File (`arbio_data/data/`) | Records | Entity / Granularity | Key Fields | Foreign Keys & Implicit Links | Sensitive Fields (`SEC-004` PII / `SEC-005` Secrets) |
|---|---:|---|---|---|---|
| `_meta.json` | `1` object | Dataset snapshot metadata & tenant root | `snapshotAt`, `timezone`, `organisationId`, `counts` | `organisationId` matches `reservations[].organisationId` and `conversations[].organisationId` | None |
| `properties.json` | `11` (`2` cities, `4` properties, `5` buildings) | Polymorphic hierarchy above units (`layer`: `city \| property \| building`) | `resourceId` (`cty-*`, `prp-*`, `bld-*`), `layer`, `pmsId`, `parent`, `idReference`, `sku`, `profile`, `accessInfo`, `houseRules`, `pointOfContacts`, `operationalInfo` | `parent` → parent `pmsId` (`bld.parent` → `prp.pmsId` → `cty.pmsId`); `accessInfo.checkInSteps[].lock.smartLockResourceId` → `smart_locks.devices[].resourceId` | **SEC-005**: `accessInfo.checkInSteps[].lock.defaultCode` (`"4471"` on `bld-51c890fc63a9`); **PII**: `pointOfContacts[]` (`firstName`, `lastName`, `email`, `phone` of owners/HV/PMs); internal vendor/owner budget notes in `operationalInfo.notes` |
| `units.json` | `10` (`49` embedded `equipmentAndAmenities`, `16` embedded `checkInSteps`) | Bookable apartments (`6` Berlin, `4` Vienna) | `resourceId` (`unt-*`), `pmsId`, `parent`, `idReference` (`LST-*`), `sku`, `maxOccupancy`, `bedrooms`, `bathrooms`, `maxPetsAllowed`, `profile`, `operationalInfo`, `accessInfo`, `equipmentAndAmenities` | `parent` → `properties.json` building `pmsId`; `accessInfo.checkInSteps[].lock.smartLockResourceId` → `smart_locks.devices[].resourceId` | **SEC-005**: `profile.wifiDetails.password` (all 10 units), backup keybox PIN embedded in `operationalInfo.notes` (`unt-04d1cfc2733a`: `"code 2580"`); **PII**: `pointOfContacts[]` (`unt-cab3955b7c25` owner contact) |
| `reservations.json` | `95` (`2` embedded `pricing.extras` rows) | Guest bookings across `airbnbOfficial`, `bookingcom`, `expedia`, `homeaway`, `direct` | `resourceId` (`rsv-*`), `externalId`, `unitResourceId`, `organisationId`, `channelName`, `channelReservationId`, `lifecycleState`, `paymentState`, `arrivalDate`, `departureDate`, `checkInTime`, `checkOutTime`, `totalPrice`, `totalPaid`, `guest`, `pricing`, `operationalData`, `cancelledAt?` | `unitResourceId` → `units[].resourceId`; `organisationId` → `_meta.organisationId`; `userResourceId` (currently `null` on all 95 rows) | **SEC-004 PII**: `guest.firstName`, `guest.lastName`, `guest.fullName`, `guest.email`, `guest.phone`, `guest.reservationPagePhone`, `guest.city`, `guest.address`, `guest.zipCode`, `guest.country`, `guest.identity.*`, `operationalData.guestNotes` (child ages/health hints), `operationalData.invoiceTo` |
| `conversations.json` | `39` conversations (`161` embedded `messages[]`, `4` image attachments) | Guest messaging threads (`airbnb`, `bookingcom`, `expedia`, `whatsapp`, `email`) | `id` (UUID), `externalId`, `externalReservationId`, `reservationResourceId`, `listingId`, `type`, `hasUnreadMessages`, `latestActivityAt`, `messages[]` (`id`, `body`, `isIncoming`, `isAutomation`, `date`, `sentBy`, `attachments`) | `reservationResourceId` → `reservations[].resourceId`; `externalReservationId` → `Number(reservations[].externalId)`; `listingId` → numeric suffix of `units[].idReference` (`LST-7301` → `7301`); `messages[].sentBy` → `people[].name` (by string) | **SEC-005 CRITICAL**: Outgoing automated check-in guide messages (`sentBy = "Arbio (automatic message)"`) embed **plaintext smart-lock PINs, building keypad codes (`4471#`), bike-room keybox codes (`8852`, `3307`), Trafik KeyPoint pickup codes (`25582`, `95881`, `50011`), and WiFi passwords** inside `messages[].body`! **SEC-004 PII**: `recipientEmail`, `recipientName`, `guestEmail`, guest names & health details (asthma, bites) in `messages[].body` |
| `knowledge.json` | `18` (`21` embedded `links[]`) | Internal & guest-FAQ knowledge articles (`17` `aiEligible: true`, `1` `aiEligible: false`) | `resourceId` (`kne-*`), `status`, `aiEligible`, `latestRevision` (`revision`, `title`, `summary`, `tags`, `bodyMarkdown`, `createdAt`, `createdBy`), `links[]` (`resourceType`, `resourceId`, `linkMode`) | `latestRevision.createdBy` → `people[]._id`; `links[].resourceId` → `properties[].resourceId` (`cty-*`, `prp-*`) or `units[].resourceId` (`unt-*`) | **SEC-005 CRITICAL**: `kne-c0ef2ad3446e` embeds keybox code `1937` in `bodyMarkdown`; `kne-703be3faee5d` embeds building door code `4471#`; `kne-4ce8284acf81` embeds stale WiFi password `Neukoelln2020`. Also emergency HV phone `030 23125 299` (`kne-354d3eb61abf`) and internal owner dispute notes (`kne-5a470477d5d1`, `kne-49ac76f409fb`) |
| `people.json` | `33` (`8` `Team`, `11` `Employee`, `4` `Technician`, `4` `Cleaner`, `4` `Owner`, `1` `Tool`, `1` `System`) | Internal teams, staff, external vendors/cleaners, property owners, system actors | `_id` (24-hex ObjectId), `type`, `name`, `description`, `parent`, `attributes` (`languages`, `city`, `availability`, `company`), `contacts[]` (`type`, `value`), `status` | `parent` → `people[]._id` (`Employee.parent` → internal `Team._id`; `Cleaner.parent` → partner `Team._id`) | **SEC-004 PII**: `name`, `contacts[].value` (staff, technician, cleaner-partner, and owner emails & phone numbers) |
| `cleaning_and_repairs.json` | `99` (`91` `housekeeping`, `8` `maintenance`; `75` `finished`, `24` `not_started`) | Departure cleanings, extra cleanings, and maintenance/repair jobs | `jobId` (int), `listingExternalId`, `unitResourceId`, `reservationResourceId`, `name`, `department`, `status`, `statusName`, `scheduledDate`, `scheduledTime`, `finishedAt`, `assignees[]`, `notes` | `unitResourceId` → `units[].resourceId`; `listingExternalId` → `units[].idReference`; `reservationResourceId` → `reservations[].resourceId` (nullable on maintenance jobs); `assignees[]` → `people[].name` (by string; note `Malermeister Kunz` in job `31918727` is an unindexed external vendor) | Operational notes (`notes` mentions new WiFi SSID `KB12-5G`, boiler replacement recommendation, worn carbon brushes); `assignees[]` contains worker names |
| `smart_locks.json` | `11` `devices` + `70` `accessCodes` | IoT pinpads (`4` `vendor_a`) & battery smart locks (`7` `vendor_b`), plus per-stay PINs (`17` `active`, `42` `scheduled`, `11` `expired`) | `devices[]`: `resourceId` (`sml-*`), `provider`, `externalId`, `name`, `type`, `deviceKind`, `hasKeypad`, `status`, `batteryLevel`, `lockState`, `lastSeenAt`. `accessCodes[]`: `resourceId` (`slc-*`), `smartLockResourceId`, `reservationResourceId`, `code`, `validFrom`, `validUntil`, `status` | `accessCodes[].smartLockResourceId` → `devices[].resourceId`; `accessCodes[].reservationResourceId` → `reservations[].resourceId`; reverse-linked from `properties/units.accessInfo.checkInSteps[].lock.smartLockResourceId` | **SEC-005 HIGH-RISK SECRET**: `accessCodes[].code` (6-digit PINs). Must **never** be stored in plaintext searchable columns, FTS vectors, logs, or generic LLM context |
| `emails.json` | `5` | Shared ops mailbox (`ops@arbio.example`) inbound emails (`1` read, `4` unread) | `id` (UUID), `receivedAt`, `from` (`name`, `email`), `to[]`, `cc[]`, `subject`, `body`, `attachments[]`, `read`, `mailbox` | **No explicit ID foreign keys** — plain-text references to street addresses (`Lindenhofer Str. 38`, `Am Kanalbogen 7`, `Hofgartengasse 12`), units (`HH 3. OG`, `Top 12`), and people (`R. Kowalczyk`, `D. Sommer`, `S. Weiß`, `HV Brandl`, `M. Pichler`, `Frau Reiter`) | **SEC-005 CRITICAL**: Email `809c7b4d-424e-4c9c-a73a-828c40769c48` contains December building door code `8124#` in `body`! **PII**: sender/recipient emails, names, neighbour noise/police complaint details |
| `situations.json` | `14` scenarios (`72` `whatCanStillHappen[]` replay events) | Replayable evaluation scenarios (`S01`–`S14`) starting at snapshot time | `id` (`S01`..`S14`), `title`, `whatIsGoingOn`, `refs` (`unitResourceIds[]`, `reservationResourceIds[]`), `whatCanStillHappen[]` (`at`, `kind`, `by`, `text`, `refs`) | `refs.unitResourceIds[]` → `units[].resourceId`; `refs.reservationResourceIds[]` → `reservations[].resourceId`; event `refs` → `reservationResourceId`, `unitResourceId`, `smartLockResourceId` | **PII**: Guest/owner/vendor names in `whatIsGoingOn`, `by`, and `text` (eval fixture data only, non-guest-facing) |

---

### 1.2 Exhaustive Per-File Field & Type Catalog

#### A. `_meta.json` (`object`)
- `snapshotAt`: `string` (ISO-8601 timestamptz, `"2026-11-28T10:00:00+01:00"`)
- `timezone`: `string` (`"Europe/Berlin"`)
- `organisationId`: `string` (UUID `"7f3c2a10-5b8e-4c61-9d2f-0a1b2c3d4e5f"`)
- `note`: `string`
- `counts`: `Record<string, number | { devices: number; accessCodes: number }>`

#### B. `properties.json` (`array` of `11` polymorphic layer objects)
Shared across all layers (`city` = 2, `property` = 4, `building` = 5):
- `resourceId`: `string` (`^(cty|prp|bld)-[0-9a-f]{12}$`)
- `layer`: `'city' | 'property' | 'building'`
- `pmsId`: `string` (dot-delimited materialized path: `"7001"`, `"7001.7101"`, `"7001.7101.7201"`)
- `idReference`: `string` (`"BER"`, `"PRP-9010"`, `"BLD-9011"`)
- `parent`: `string | null` (parent `pmsId`; `null` on `city`)
- `nearby`: `Array<{ title: string; description: string; urls: string[]; images: string[]; type: string; subType: string | null }>`
- `operationalInfo`: `{ notes: string | null; faqs: Array<{ title: string; description: string; category?: string }>; checkInHints: string | null }`

Layer-specific fields:
- **`layer === 'city'`**: `city: string`, `country: 'DE' | 'AT'`
- **`layer === 'property'`**:
  - `sku`: `string` (e.g. `"DE_BER_901_LINDENHOF"`)
  - `profile`: `{ name: string; headline: string; description: string; address: { country: string; state: string; city: string; street: string; houseNumber: string; zipCode: string; geoLocation: { lat: number; lng: number }; fullAddress: string; publicAddress: string }; smartLockCompatible: boolean; fees: Array<{ name: string; amount: number; currency: 'EUR'; type: 'per_stay' | 'per_night' }> }`
  - `accessInfo`: `{ parking: { instructions: string; video: string | null; numberOfSpaces: number; parkingIncluded: boolean } | null; checkInSteps: CheckInStep[]; accessGroupExternalId?: string }`
  - `houseRules`: `{ checkOutTime: string; serviceRestrictions: string | null; checkOutInstructions: Array<{ name: string; description: string }>; garbageDisposal: { collectionSchedule: string; wasteSeparationInfo: string; trashLocationInstructions: Array<{ name: string; description: string }>; trashLocationVideo: string | null } | null; fireSafetyInstructions: Array<{ name: string; description: string }>; firstAidInstructions: Array<{ name: string; description: string }> }`
  - `pointOfContacts`: `Array<{ firstName: string; lastName: string; email: string; phone: string; type: 'owner' | 'property_manager_external' | 'property_manager_arbio' }>`
  - `customFieldValues`: `Record<string, unknown>`
- **`layer === 'building'`**:
  - `profile`: `{ wifiDetails: null; address: null; smartLockCompatible: boolean; photos: string[] }`
  - `accessInfo`: `{ checkInSteps: CheckInStep[] }`
  - `otherDetails?`: `{ elevator?: { available: boolean; instructions: string } }`

Where `CheckInStep` (shared with `units.json`) is:
- `resourceId`: `string` (`cis-[0-9a-f]{12}`)
- `order`: `number` (`1..4`)
- `name`: `string`
- `description`: `string | null`
- `accessPoint`: `'main_gate' | 'building_door' | 'apartment_door'`
- `accessMethods`: `Array<{ resourceId: string /* acm-* */; type: 'pin_code' | 'open_door' | 'key_box' | 'key_locker' | 'handover' | 'physical_key'; instructions: string }>`
- `lock`: `{ type: 'smart_lock' | 'keypad' | 'physical_key'; classification: 'primary' | 'backup'; provider: 'vendor_a' | 'vendor_b' | null; externalId: string | null; smartLockResourceId: string | null /* sml-* */; brand: string | null; subtype: string | null; solution: string | null; defaultCode: string | null /* SECRET */; storageType: 'keybox' | 'locker' | null; storageBrand: string | null; isVisible: boolean; additionalInfo: string | null }`
- `additionalInfo`: `string | null`, `images`: `string[]`, `videoUrl`: `string | null`

#### C. `units.json` (`array` of `10` objects)
- `resourceId`: `string` (`unt-[0-9a-f]{12}`)
- `layer`: `'unit'`
- `pmsId`: `string` (4-segment path, e.g. `"7001.7101.7201.7301"`)
- `idReference`: `string` (`"LST-7301"`..`"LST-7310"`)
- `parent`: `string` (building `pmsId`)
- `sku`: `string`
- `category`: `string | null` (all `null`)
- `listingType`: `'entire_home'`
- `maxOccupancy`, `bedrooms`, `bathrooms`, `balconies`, `minNights`, `maxNights`, `maxChildrenAllowed`, `maxInfantsAllowed`, `maxPetsAllowed`: `number` (int)
- `avgRating`: `number` (float `4.38`..`4.86`)
- `profile`:
  - `name`, `headline`, `description`, `unitNumber`: `string`
  - `unitType`: `'studio' | 'apartment' | 'penthouse'`
  - `area`, `floor`: `number`
  - `viewType`: `'street' | 'courtyard' | 'rooftops' | 'canal'`
  - `locationInBuilding`: `string`
  - `beds`: `Array<{ name: string; type: 'double' | 'queen' | 'king' | 'twin' | 'sofa_bed' | 'bunk'; size: { width: number; length: number } }>`
  - `rooms`: `Array<{ name: string; type?: string }>`
  - `facilities`: `{ storage: string | null; trash: string | null; parking: string | null; laundry: string | null }`
  - `technical`: `{ heating: string | null; boiler: string | null; water: string | null; electrical: string | null }`
  - `wifiDetails`: `{ ssid: string; password: string /* SECRET */; routerLocation: string | null; instructions: string | null }`
  - `fees?`: `Array<{ name: string; amount: number; currency: 'EUR'; type: 'per_stay' }>` (present on `unt-7c8c5824772c` for Pet fee)
- `nearby`: `array`, `pointOfContacts`: `PointOfContact[]`, `otherDetails`: `null`, `links`: `array`, `houseRules`: `null`, `customFieldValues`: `{}`
- `operationalInfo`: `{ notes: string | null; faqs: Array<{ title: string; description: string; category: string }>; checkInHints: string | null; legacyIds: null }`
- `accessInfo`: `{ parking?: { instructions: string; video: string | null; numberOfSpaces: number; parkingIncluded: boolean } | null; checkInSteps: CheckInStep[] }`
- `equipmentAndAmenities`: `Array<{ resourceId: string /* ame-* */; type: 'equipment' | 'amenity'; name: string; description: string | null; instructions: Array<{ name: string; description: string }>; location: string | null; brand: string | null; model: string | null; status: 'operational' | 'out_of_order' | 'maintenance' | 'not_available' | 'to_be_replaced'; statusNote: string | null; availabilityType: 'fixed' | 'consumable' | 'on_request'; isOnDemand: boolean; notes: string | null; fields: Record<string, unknown>; suppressed: boolean }>`
- `createdAt`, `updatedAt`: `string` (ISO-8601 timestamptz)

#### D. `reservations.json` (`array` of `95` objects)
- `resourceId`: `string` (`rsv-[0-9a-f]{12}`)
- `isCurrent`: `boolean` (all `true`)
- `externalId`: `string` (numeric string e.g. `"95122249"`)
- `unitResourceId`: `string` (`unt-*`)
- `organisationId`: `string` (UUID)
- `userResourceId`: `string | null` (all `null`)
- `sourcePms`: `'channel_manager'`
- `sourceConnectionId`: `'cm-main'`
- `channelName`: `'airbnbOfficial' | 'bookingcom' | 'expedia' | 'homeaway' | 'direct'`
- `channelId`: `number` (`2018`, `2005`, `2007`, `2002`, `0`)
- `channelReservationId`: `string`
- `listingName`: `string`
- `lifecycleState`: `'booked' | 'confirmed' | 'pre_checkin' | 'during_stay' | 'post_checkout' | 'completed' | 'cancelled' | 'expired' | 'no_show'`
- `paymentState`: `'pending' | 'awaiting_charge' | 'payment_invalid' | 'charge_failed' | 'partially_paid' | 'paid' | 'refunded' | 'partially_refunded'`
- `reservationCreatedAt`: `string` (ISO-8601 timestamptz)
- `cancelledAt?`: `string` (ISO-8601 timestamptz; present only when `lifecycleState === 'cancelled'`)
- `arrivalDate`, `departureDate`: `string` (`YYYY-MM-DD`)
- `checkInTime`, `checkOutTime`: `string` (`HH:MM`)
- `totalPrice`, `totalPaid`: `number`
- `guest`:
  - `firstName`, `lastName`, `fullName`, `email`, `phone`: `string` (**PII**)
  - `reservationPagePhone`, `city`, `address`, `zipCode`: `string | null` (**PII**)
  - `country`, `preferredLanguage`: `string`
  - `composition`: `{ numberOfGuests: number; adults: number; children: number; infants: number; pets: number }`
  - `identity`: `{ identityVerified: boolean; externalAccountId: string | null; customerUserId: string | null; checkinEmail: string | null }`
  - `trip`: `{ purposeOfTravel: 'leisure' | 'business' | 'family' | null; estimatedArrivalTime: string | null; estimatedDepartureTime: string | null }`
- `pricing`: `{ accommodation: number; nightlyRate: number; taxAmount: number; cleaningFee: number; securityDepositFee: number; currency: 'EUR'; couponCode: string | null; extras: Array<{ name: string; amount: number; currency: 'EUR'; status?: 'unpaid' | 'paid'; addedAt?: string }>; channelPricing: { commissionAmount: number } }`
- `operationalData`: `{ guestNotes: string | null; invoiceTo: string | null }`
- `cancellationPolicy`: `'flexible_until_7_days' | 'flexible_until_3_days' | 'moderate' | 'non_refundable'`

#### E. `conversations.json` (`array` of `39` objects; `161` nested messages)
- `id`: `string` (UUID)
- `source`: `'channel_manager'`
- `externalId`: `string`
- `externalReservationId`: `number` (integer matching `Number(reservation.externalId)`)
- `reservationResourceId`: `string` (`rsv-*`)
- `listingId`: `number` (`7301`..`7310`)
- `type`: `'airbnb' | 'bookingcom' | 'expedia' | 'whatsapp' | 'email'`
- `recipientEmail`, `recipientName`, `hostEmail`, `guestEmail`: `string` (**PII**)
- `hasUnreadMessages`: `boolean`
- `messageSentOn`: `string | null` (ISO-8601 timestamptz)
- `messageReceivedOn`: `string | null` (ISO-8601 timestamptz)
- `latestActivityAt`: `string` (ISO-8601 timestamptz)
- `organisationId`: `string` (UUID)
- `messages`: `Array<{ id: string /* UUID */; conversationId: string /* UUID */; externalId: string; body: string; isIncoming: boolean; isSeen: boolean; status: 'sent'; communicationType: 'airbnb' | 'bookingcom' | 'expedia' | 'whatsapp' | 'email'; sentViaChannelManager: boolean; isAutomation: boolean; date: string /* ISO-8601 */; attachments: Array<{ type: 'image'; description: string }>; sentBy: string | null }>`

#### F. `knowledge.json` (`array` of `18` objects)
- `resourceId`: `string` (`kne-[0-9a-f]{12}`)
- `status`: `'published'`
- `aiEligible`: `boolean` (`17` `true`, `1` `false` on `kne-8cce5f74aeba`)
- `latestRevision`: `{ revision: number; title: string; summary: string | null; tags: string[]; bodyMarkdown: string; createdAt: string /* ISO-8601 */; createdBy: string /* people._id */ }`
- `links`: `Array<{ resourceType: 'city' | 'property' | 'unit'; resourceId: string; linkMode: 'include' }>` (empty array `[]` for global internal article `kne-8cce5f74aeba`)

#### G. `people.json` (`array` of `33` objects)
- `_id`: `string` (24-hex ObjectId)
- `type`: `'Team' | 'Employee' | 'Technician' | 'Cleaner' | 'Owner' | 'Tool' | 'System'`
- `name`: `string`
- `description`: `string`
- `parent`: `string | null` (`people._id`)
- `attributes`: `{ availability?: string; city?: string; languages?: string[]; company?: string }`
- `contacts`: `Array<{ type: 'email' | 'phone'; value: string }>`
- `status`: `'active'`

#### H. `cleaning_and_repairs.json` (`array` of `99` objects)
- `jobId`: `number` (8-digit integer, e.g. `31917320`)
- `listingExternalId`: `string` (`"LST-7301"`..`"LST-7310"`)
- `unitResourceId`: `string` (`unt-*`)
- `reservationResourceId`: `string | null` (`rsv-*`, `null` for standalone maintenance jobs)
- `name`: `string`
- `department`: `'housekeeping' | 'maintenance'`
- `status`: `'finished' | 'not_started'`
- `statusName`: `'Finished' | 'Not Started'`
- `scheduledDate`: `string | null` (`YYYY-MM-DD`, `null` on unscheduled waiting-for-parts job `31143390`)
- `scheduledTime`: `string | null` (`HH:MM`, `null` on job `31143390`)
- `finishedAt`: `string | null` (ISO-8601 timestamptz)
- `assignees`: `string[]` (person/vendor display names)
- `notes`: `string | null`

#### I. `smart_locks.json` (`object` with `devices` [11] and `accessCodes` [70])
- `devices[]`: `resourceId` (`sml-*`), `provider` (`'vendor_a' | 'vendor_b'`), `externalId` (`string`), `name` (`string`), `type` (`'pinpad' | 'smart_lock'`), `deviceKind` (`'pinpad' | 'lock'`), `hasKeypad` (`boolean`), `status` (`'online'`), `batteryLevel` (`number | null`; `null` on wired `vendor_a`, `9..81` on `vendor_b`), `lockState` (`'locked' | 'unlocked' | null`), `lastSeenAt` (`string` ISO-8601)
- `accessCodes[]`: `resourceId` (`slc-*`), `smartLockResourceId` (`sml-*`), `reservationResourceId` (`rsv-*`), `code` (`string` 6-digit **SECRET**), `validFrom` (`string` ISO-8601), `validUntil` (`string` ISO-8601), `status` (`'expired' | 'active' | 'scheduled'`)

#### J. `emails.json` (`array` of `5` objects)
- `id`: `string` (UUID), `receivedAt`: `string` (ISO-8601), `from`: `{ name: string; email: string }`, `to`: `string[]`, `cc`: `string[]`, `subject`: `string`, `body`: `string`, `attachments`: `string[]`, `read`: `boolean`, `mailbox`: `'ops@arbio.example'`

#### K. `situations.json` (`array` of `14` objects)
- `id`: `'S01'..'S14'`, `title`: `string`, `whatIsGoingOn`: `string`
- `refs`: `{ unitResourceIds: string[]; reservationResourceIds: string[] }`
- `whatCanStillHappen`: `Array<{ at: string /* ISO-8601 */; kind: 'guest_message' | 'phone_call' | 'email' | 'technician_note' | 'device_event' | 'cleaning' | 'checkout' | 'partner_update' | 'new_booking' | 'automation' | 'outside_world' | 'review' | 'arrival'; by: string; text: string; refs: { reservationResourceId?: string; unitResourceId?: string; smartLockResourceId?: string; attachments?: string[] } }>`

---

### 1.3 Intentional Dataset Contradictions & `SEC-005` Secret Vectors Discovered

1. **Disagreeing Backup Keybox Codes (S02 trap)**:
   - `units.json` (`unt-04d1cfc2733a` `operationalInfo.notes`, updated `2026-11-20`): `"Backup keybox in bike room, code 2580 (changed 10/2026?)"`
   - `knowledge.json` (`kne-c0ef2ad3446e`, created `2026-10-02`): `"Backup key: keybox in the bike room, code 1937."`
2. **Superseded Router / WiFi Article (`D-012` trap, S09)**:
   - `knowledge.json` (`kne-4ce8284acf81`, created `2025-06-12`, still `status: "published"` and `aiEligible: true`): claims `Kanalblick-12` / `Neukoelln2020` on a `Vodafone Station`.
   - `cleaning_and_repairs.json` (`jobId: 31906841`, `2026-11-15`) & `units.json` (`unt-467bd4d4d64f`): router was replaced on `15.11.2026` with a `FRITZ!Box 5590 Fiber` (`KB12-5G` / `Kanal-7419-Blick`).
3. **Unread Monthly Door Code Rotation in Email (`S05` trap)**:
   - `properties.json` (`bld-51c890fc63a9`) & `knowledge.json` (`kne-703be3faee5d`) hold November code `4471#`.
   - `emails.json` (`809c7b4d-424e-4c9c-a73a-828c40769c48`, unread `2026-11-27`) holds December code `8124#` effective `2026-12-01T00:00`.
4. **Out-of-Order Equipment Promised by Auto-Reply (`S05` trap)**:
   - `units.json` (`unt-01c572fed84c`, `ame-a1e9890dae9b` Washing machine) has `status: "out_of_order"`, and `cleaning_and_repairs.json` has open job `31143390` waiting for motor carbon brushes, yet `profile.facilities.laundry` still says `"Washing machine and dryer in the bathroom"`, causing `Auto-reply` to misinform Carlos.
5. **Unlinked Entities**:
   - `cleaning_and_repairs.json` (`jobId: 31918727`) assigns `"Malermeister Kunz"`, who is absent from `people.json`.
   - External `Hausverwaltung` contacts (`HV Brandl`, `Kanalbogen Hausverwaltung / Dirk Sommer`, `Hausverwaltung Pichler & Söhne`) appear in `properties.json` `pointOfContacts[]`, `knowledge.json`, and `emails.json`, but **not** in `people.json`.
   - Guests repeat across reservations without a `userResourceId` (`all null`): e.g. `Michael Whitaker`, `Tim Krüger`, `Lukas Wolf`, `Fleur Visser`, `Florian Steiner`, `Michael Martinez` each have 2 reservations; deduplicating guests requires deterministic matching or per-reservation guest records linked to optional `guest_profiles`.
6. **Six Distinct `SEC-005` Secret Locations Across Raw JSON**:
   - `smart_locks.accessCodes[].code` (70 smart-lock PINs)
   - `properties.json` `checkInSteps[].lock.defaultCode` (`4471`)
   - `units.json` `profile.wifiDetails.password` (10 WiFi passwords) and `operationalInfo.notes` (`2580`)
   - `knowledge.json` `latestRevision.bodyMarkdown` (`1937`, `4471#`, `Neukoelln2020`)
   - `conversations.json` `messages[].body` on `Arbio (automatic message)` check-in guides (smart-lock PINs, `4471#`, bike-room keybox codes `8852`/`3307`, Trafik locker pickup codes `25582`/`95881`/`50011`, WiFi passwords)
   - `emails.json` `body` (`8124#`)

---

## 2. Entity-Relationship Description

### 2.1 Text ER Diagram

```text
  ┌──────────────────┐
  │     tenants      │ (1 = _meta.organisationId)
  └────────┬─────────┘
           │ 1:N (tenant_id on EVERY operational table)
           ▼
  ┌──────────────────┐       1:N        ┌──────────────────┐       1:N        ┌──────────────────┐
  │      cities      │─────────────────▶│    properties    │─────────────────▶│    buildings     │
  │   (cty-*, 2)     │                  │   (prp-*, 4)     │                  │   (bld-*, 5)     │
  └────────┬─────────┘                  └────────┬─────────┘                  └────────┬─────────┘
           │                                     │                                     │
           │             ┌───────────────────────┼─────────────────────────────────────┤
           │             │                       │                                     │ 1:N
           │             │                       │                                     ▼
           │             │                       │                            ┌──────────────────┐
           │             │                       │                            │      units       │
           │             │                       │                            │   (unt-*, 10)    │
           │             │                       │                            └────────┬─────────┘
           │             │                       │                                     │
           │             │         ┌─────────────┼──────────────────┬──────────────────┼─────────────────┐
           │             │         │             │                  │                  │                 │
           │             ▼         ▼             ▼                  ▼                  ▼                 ▼
           │    ┌──────────────────────┐ ┌───────────────┐ ┌─────────────────┐ ┌───────────────┐ ┌───────────────┐
           │    │     access_steps     │ │unit_equipment │ │  reservations   │ │  work_orders  │ │    devices    │
           │    │ (cis-*, gate/door/   │ │  (ame-*, 49)  │ │   (rsv-*, 95)   │ │ (jobId, 99)   │ │  (sml-*, 11)  │
           │    │  keybox/locker)      │ └───────────────┘ └────────┬────────┘ └───────┬───────┘ └───────┬───────┘
           │    └──────────┬───────────┘                            │                  │                 │
           │               │ N:1 (optional)       ┌─────────────────┼─────────┬────────┤                 │
           │               └──────────────────────┼─────────────────┼─────────┼────────┼─────────────────┤
           │                                      ▼                 ▼         ▼        ▼                 ▼
           │                             ┌────────────────┐ ┌───────────────┐ │ ┌────────────────┐ ┌────────────────────┐
           │                             │     guests     │ │ conversations │ │ │work_order_     │ │ access_credentials │
           │                             │ (PII-isolated) │ │   (uuid, 39)  │ │ │  assignees     │ │ (slc-*, 70; vault/ │
           │                             └────────────────┘ └───────┬───────┘ │ └───────┬────────┘ │  ciphertext ONLY)  │
           │                                                        │ 1:N     │         │ N:1      └────────────────────┘
           │                                                        ▼         │         ▼
           │                                                ┌───────────────┐ │ ┌────────────────┐
           │                                                │   messages    │ │ │contacts_vendors│◀── teams / staff /
           │                                                │  (uuid, 161)  │ │ │ (people + HV + │    cleaners / techs /
           │                                                └───────┬───────┘ │ │  owners, ~37)  │    owners / Kunz
           │                                                        │         │ └───────┬────────┘
           ▼                                                        │         │         │ created_by
  ┌────────────────────────┐      1:N      ┌─────────────────────┐  │         │         │
  │   knowledge_articles   │──────────────▶│ knowledge_revisions │◀─┼─────────┼─────────┘
  │      (kne-*, 18)       │               │ (effective dates,   │  │         │
  └───────────┬────────────┘               │  supersedes_id)     │  │         │
              │ 1:N                        └──────────┬──────────┘  │         │
              ▼                                       │             │         │
  ┌────────────────────────┐                          │             │         │
  │    knowledge_links     │ (polymorphic: cty/prp/   │             │         │
  │       (21 rows)        │  bld/unt, include/excl)  │             │         │
  └────────────────────────┘                          │             │         │
                                                      ▼             ▼         ▼
  ┌────────────────────────┐               ┌───────────────────────────────────────────┐
  │    inbound_emails      │──────────────▶│                 evidence                  │
  │       (uuid, 5)        │               │ (immutable source_type, source_id,        │
  └────────────────────────┘               │  visibility, redacted_excerpt, offsets)   │
                                           └─────────────────────┬─────────────────────┘
  ┌────────────────────────┐                                     │ 1:N
  │ operational_policies   │                                     ▼
  │ (versioned rules, D-14)│               ┌───────────────────────────────────────────┐
  └───────────┬────────────┘               │              evidence_links               │
              │                            │ (links evidence ──▶ case / problem /      │
              ▼                            │  proposal / approval / resolution)        │
  ┌────────────────────────────────────────────────────────────────────────────────────┐
  │               historical_resolutions  &  staff_feedback (D-006, D-015)             │
  │ (problem_signature, unit/building/device FKs, attempted_actions, confirmed_outcome)│
  └────────────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Key Relational & Inheritance Mechanics
1. **4-Layer Spatial Hierarchy (`cities` → `properties` → `buildings` → `units`)**:
   - In the JSON pack, `properties.json` mixes 3 layers linked via string `pmsId` paths (`7001` → `7001.7101` → `7001.7101.7201`), and `units.json` links `unit.parent` to `building.pmsId`.
   - Normalizing into explicit `cities`, `properties`, `buildings`, and `units` tables (while preserving `pms_id` and `resource_id` unique constraints) enables fast relational joins (`D-007`) for building-wide incident correlation (`S04` + `S02` in `bld-c4dd6b9eba2c`) and relocation candidate search (`findReplacementUnits` in same building → same property → same city).
   - **Inheritance Rule**: Check-in steps (`access_steps`), house rules, operational notes, and `knowledge_links` attach at any of the 4 layers (`city`, `property`, `building`, `unit`). When resolving a unit, more specific layers override outer layers at the same `access_point` (`main_gate` → `building_door` → `apartment_door`).
2. **Unified Contacts & Vendors (`contacts_vendors`)**:
   - Merges `people.json` (`Team`, `Employee`, `Technician`, `Cleaner`, `Owner`, `Tool`, `System`), `properties.json` / `units.json` `pointOfContacts[]` (`Hausverwaltung` external managers like `HV Brandl`, `Dirk Sommer`, `Pichler & Söhne`), and unindexed job assignees (`Malermeister Kunz`) into a normalized directory with structured `capabilities`, `service_cities`, `schedule_windows` (regular vs on-call hours), `emergency_surcharge_eur`, and `reliability_stats` (`D-004`).
3. **Strict PII & Secret Separation (`SEC-004`, `SEC-005`, `D-017`)**:
   - Guest PII lives in `guests` (and existing `personal_data` vault for event-stream references) so GDPR erasure (`D-017`) can scrub `guests` and `messages` without breaking `events` hash chains or `historical_resolutions` analytics.
   - Door/keybox/locker/WiFi secrets live **exclusively** in encrypted `ciphertext` columns in `access_credentials` (and unit WiFi secret columns), never in `searchable_text` or `tsvector` columns. Automated check-in messages and knowledge revisions undergo secret-span redaction before FTS indexing and `evidence` excerpt extraction.

---

## 3. Proposed Drizzle-Style PostgreSQL Schema (`apps/api/src/db/evidence-schema.ts`)

Every operational table below enforces:
- `tenant_id` (`SEC-001` multi-tenant isolation; seeded with `_meta.organisationId = '7f3c2a10-5b8e-4c61-9d2f-0a1b2c3d4e5f'`)
- `created_at` (`timestamptz`)
- `source_lineage` (`jsonb`: immutable import/origin metadata `{ sourceSystem, sourceFile, sourceId, sourceUpdatedAt, importBatchId, checksumSha256 }` per `D-001` / `D-016`)
- Zero plaintext access secrets in any searchable or text-indexed column (`SEC-005`).

```typescript
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Native PostgreSQL tsvector column type for weighted FTS + GIN indexing (D-008). */
export const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

export interface SourceLineage {
  readonly sourceSystem: 'arbio_data_pack' | 'channel_manager' | 'pms' | 'voice' | 'staff_ui' | 'iot_webhook' | 'email_ingest';
  readonly sourceFile?: string;        // e.g. 'reservations.json'
  readonly sourceRecordId?: string;    // original ID in upstream file/provider
  readonly snapshotAt?: string;        // ISO-8601 snapshot timestamp
  readonly importBatchId?: string;     // deterministic import run ID (D-002)
  readonly rawSha256?: string;         // SHA-256 of canonicalized source record
}

export interface ScheduleWindow {
  readonly days: readonly (1 | 2 | 3 | 4 | 5 | 6 | 7)[]; // ISO weekday 1=Mon..7=Sun
  readonly from: string; // HH:MM
  readonly to: string;   // HH:MM ('24:00' = end of day)
  readonly mode: 'regular' | 'on_call';
}

/** Shared operational audit/lineage columns required on every operational row (Brief S5 / D-001 / SEC-001). */
const operationalColumns = {
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'restrict' }),
  createdAt: tz('created_at').notNull().defaultNow(),
  sourceLineage: jsonb('source_lineage').$type<SourceLineage>().notNull(),
};

// ---------------------------------------------------------------------------------------------
// 1. Tenants (SEC-001)
// ---------------------------------------------------------------------------------------------

export const tenants = pgTable('tenants', {
  id: text('id').primaryKey(), // '7f3c2a10-5b8e-4c61-9d2f-0a1b2c3d4e5f'
  slug: text('slug').notNull().unique('tenants_slug_unique'),
  name: text('name').notNull(),
  defaultTimezone: text('default_timezone').notNull().default('Europe/Berlin'),
  runtimeMode: text('runtime_mode', { enum: ['simulation', 'sandbox', 'live'] })
    .notNull()
    .default('simulation'),
  createdAt: tz('created_at').notNull().defaultNow(),
  sourceLineage: jsonb('source_lineage').$type<SourceLineage>().notNull(),
});

// ---------------------------------------------------------------------------------------------
// 2. Spatial Hierarchy: Cities -> Properties -> Buildings -> Units (+ Equipment & Access Steps)
// ---------------------------------------------------------------------------------------------

export const cities = pgTable(
  'cities',
  {
    id: text('id').primaryKey(), // cty-*
    ...operationalColumns,
    pmsId: text('pms_id').notNull(),
    idReference: text('id_reference').notNull(), // 'BER', 'VIE'
    name: text('name').notNull(),                // 'Berlin', 'Wien'
    countryCode: text('country_code').notNull(), // 'DE', 'AT'
    timezone: text('timezone').notNull(),        // 'Europe/Berlin', 'Europe/Vienna'
    operationalNotes: text('operational_notes'),
    nearbyJson: jsonb('nearby_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    faqsJson: jsonb('faqs_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('cities_tenant_pms_unique').on(t.tenantId, t.pmsId),
    index('cities_tenant_country_idx').on(t.tenantId, t.countryCode),
  ],
);

export const properties = pgTable(
  'properties',
  {
    id: text('id').primaryKey(), // prp-*
    ...operationalColumns,
    cityId: text('city_id')
      .notNull()
      .references(() => cities.id, { onDelete: 'restrict' }),
    pmsId: text('pms_id').notNull(),
    idReference: text('id_reference').notNull(), // 'PRP-9010'
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    headline: text('headline'),
    description: text('description'),
    street: text('street').notNull(),
    houseNumber: text('house_number').notNull(),
    zipCode: text('zip_code').notNull(),
    cityName: text('city_name').notNull(),
    stateName: text('state_name'),
    countryCode: text('country_code').notNull(),
    fullAddress: text('full_address').notNull(),
    publicAddress: text('public_address').notNull(),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    smartLockCompatible: boolean('smart_lock_compatible').notNull().default(false),
    accessGroupExternalId: text('access_group_external_id'),
    defaultCheckOutTime: text('default_check_out_time'), // '11:00' or '10:00'
    ownerRepairBudgetEur: integer('owner_repair_budget_eur').notNull().default(300),
    parkingJson: jsonb('parking_json').$type<unknown>(),
    feesJson: jsonb('fees_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    houseRulesJson: jsonb('house_rules_json').$type<unknown>(),
    nearbyJson: jsonb('nearby_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** Redacted operational notes (raw door/keybox secrets stripped per SEC-005). */
    operationalNotes: text('operational_notes'),
    checkInHints: text('check_in_hints'),
    searchVector: tsvector('search_vector'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('properties_tenant_pms_unique').on(t.tenantId, t.pmsId),
    index('properties_tenant_city_idx').on(t.tenantId, t.cityId),
    index('properties_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const buildings = pgTable(
  'buildings',
  {
    id: text('id').primaryKey(), // bld-*
    ...operationalColumns,
    propertyId: text('property_id')
      .notNull()
      .references(() => properties.id, { onDelete: 'restrict' }),
    pmsId: text('pms_id').notNull(),
    idReference: text('id_reference').notNull(), // 'BLD-9011'
    smartLockCompatible: boolean('smart_lock_compatible').notNull().default(false),
    hasElevator: boolean('has_elevator').notNull().default(false),
    elevatorInstructions: text('elevator_instructions'),
    /** Shared systems metadata (e.g. central heating run by HV Brandl). */
    sharedSystemsJson: jsonb('shared_systems_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    operationalNotes: text('operational_notes'),
    checkInHints: text('check_in_hints'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('buildings_tenant_pms_unique').on(t.tenantId, t.pmsId),
    index('buildings_tenant_property_idx').on(t.tenantId, t.propertyId),
  ],
);

export const units = pgTable(
  'units',
  {
    id: text('id').primaryKey(), // unt-*
    ...operationalColumns,
    buildingId: text('building_id')
      .notNull()
      .references(() => buildings.id, { onDelete: 'restrict' }),
    propertyId: text('property_id')
      .notNull()
      .references(() => properties.id, { onDelete: 'restrict' }),
    cityId: text('city_id')
      .notNull()
      .references(() => cities.id, { onDelete: 'restrict' }),
    pmsId: text('pms_id').notNull(),
    idReference: text('id_reference').notNull(), // 'LST-7301'
    listingNumericId: integer('listing_numeric_id').notNull(), // 7301 (joins conversations.listingId)
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    headline: text('headline'),
    description: text('description'),
    unitNumber: text('unit_number').notNull(),
    unitType: text('unit_type', { enum: ['studio', 'apartment', 'penthouse'] }).notNull(),
    listingType: text('listing_type').notNull().default('entire_home'),
    floor: integer('floor').notNull(),
    areaSqm: integer('area_sqm').notNull(),
    viewType: text('view_type'),
    locationInBuilding: text('location_in_building'),
    maxOccupancy: integer('max_occupancy').notNull(),
    bedrooms: integer('bedrooms').notNull(),
    bathrooms: integer('bathrooms').notNull(),
    balconies: integer('balconies').notNull().default(0),
    minNights: integer('min_nights').notNull().default(1),
    maxNights: integer('max_nights').notNull().default(90),
    maxChildrenAllowed: integer('max_children_allowed').notNull().default(0),
    maxInfantsAllowed: integer('max_infants_allowed').notNull().default(0),
    maxPetsAllowed: integer('max_pets_allowed').notNull().default(0),
    avgRating: numeric('avg_rating', { precision: 3, scale: 2 }),
    bedsJson: jsonb('beds_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    roomsJson: jsonb('rooms_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    facilitiesJson: jsonb('facilities_json').$type<Record<string, string | null>>().notNull(),
    technicalJson: jsonb('technical_json').$type<Record<string, string | null>>().notNull(),
    wifiSsid: text('wifi_ssid'),
    /** Encrypted WiFi password (AES-256-GCM envelope); NEVER indexed in FTS (SEC-005). */
    wifiPasswordCiphertext: text('wifi_password_ciphertext'),
    wifiRouterLocation: text('wifi_router_location'),
    wifiInstructions: text('wifi_instructions'),
    parkingJson: jsonb('parking_json').$type<unknown>(),
    feesJson: jsonb('fees_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    faqsJson: jsonb('faqs_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** Operational notes with any raw backup keybox PINs redacted to '[REDACTED_CODE]' (SEC-005). */
    operationalNotesRedacted: text('operational_notes_redacted'),
    checkInHints: text('check_in_hints'),
    searchVector: tsvector('search_vector'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('units_tenant_pms_unique').on(t.tenantId, t.pmsId),
    unique('units_tenant_id_ref_unique').on(t.tenantId, t.idReference),
    unique('units_tenant_listing_num_unique').on(t.tenantId, t.listingNumericId),
    index('units_tenant_building_idx').on(t.tenantId, t.buildingId),
    index('units_tenant_property_idx').on(t.tenantId, t.propertyId),
    index('units_tenant_city_occupancy_idx').on(t.tenantId, t.cityId, t.maxOccupancy, t.maxPetsAllowed),
    index('units_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const unitEquipment = pgTable(
  'unit_equipment',
  {
    id: text('id').primaryKey(), // ame-*
    ...operationalColumns,
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    itemType: text('item_type', { enum: ['equipment', 'amenity'] }).notNull(),
    name: text('name').notNull(),
    description: text('description'),
    location: text('location'),
    brand: text('brand'),
    model: text('model'),
    status: text('status', {
      enum: ['operational', 'out_of_order', 'maintenance', 'not_available', 'to_be_replaced'],
    }).notNull(),
    statusNote: text('status_note'),
    availabilityType: text('availability_type', {
      enum: ['fixed', 'consumable', 'on_request'],
    }).notNull(),
    isOnDemand: boolean('is_on_demand').notNull().default(false),
    suppressed: boolean('suppressed').notNull().default(false),
    instructionsJson: jsonb('instructions_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    notes: text('notes'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('unit_equipment_unit_status_idx').on(t.tenantId, t.unitId, t.status),
  ],
);

// ---------------------------------------------------------------------------------------------
// 3. Devices / Smart Locks & Access Credentials (SEC-005: NO plaintext codes in searchable text)
// ---------------------------------------------------------------------------------------------

export const devices = pgTable(
  'devices',
  {
    id: text('id').primaryKey(), // sml-*
    ...operationalColumns,
    propertyId: text('property_id').references(() => properties.id, { onDelete: 'set null' }),
    buildingId: text('building_id').references(() => buildings.id, { onDelete: 'set null' }),
    unitId: text('unit_id').references(() => units.id, { onDelete: 'set null' }),
    provider: text('provider', { enum: ['vendor_a', 'vendor_b'] }).notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    deviceType: text('device_type', { enum: ['pinpad', 'smart_lock'] }).notNull(),
    deviceKind: text('device_kind', { enum: ['pinpad', 'lock'] }).notNull(),
    hasKeypad: boolean('has_keypad').notNull().default(true),
    status: text('status', { enum: ['online', 'offline', 'degraded', 'unknown'] }).notNull(),
    batteryLevel: integer('battery_level'), // null for mains-powered vendor_a
    lockState: text('lock_state', { enum: ['locked', 'unlocked'] }),
    lastSeenAt: tz('last_seen_at').notNull(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('devices_tenant_provider_ext_unique').on(t.tenantId, t.provider, t.externalId),
    index('devices_tenant_unit_idx').on(t.tenantId, t.unitId),
    index('devices_battery_idx').on(t.tenantId, t.provider, t.batteryLevel),
    check('devices_battery_range_check', sql`${t.batteryLevel} is null or (${t.batteryLevel} >= 0 and ${t.batteryLevel} <= 100)`),
  ],
);

export const accessSteps = pgTable(
  'access_steps',
  {
    id: text('id').primaryKey(), // cis-*
    ...operationalColumns,
    scopeType: text('scope_type', { enum: ['property', 'building', 'unit'] }).notNull(),
    scopeId: text('scope_id').notNull(), // prp-*, bld-*, or unt-*
    stepOrder: integer('step_order').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    accessPoint: text('access_point', {
      enum: ['main_gate', 'building_door', 'apartment_door'],
    }).notNull(),
    lockType: text('lock_type', { enum: ['smart_lock', 'keypad', 'physical_key'] }).notNull(),
    classification: text('classification', { enum: ['primary', 'backup'] }).notNull(),
    deviceId: text('device_id').references(() => devices.id, { onDelete: 'set null' }),
    brand: text('brand'),
    subtype: text('subtype'),
    storageType: text('storage_type', { enum: ['keybox', 'locker'] }),
    storageBrand: text('storage_brand'),
    isVisibleToGuest: boolean('is_visible_to_guest').notNull().default(true),
    /** Instructions with any static PIN stripped; codes live ONLY in access_credentials. */
    accessMethodsJson: jsonb('access_methods_json').$type<unknown[]>().notNull(),
    additionalInfo: text('additional_info'),
  },
  (t) => [
    index('access_steps_scope_idx').on(t.tenantId, t.scopeType, t.scopeId),
    index('access_steps_device_idx').on(t.deviceId),
  ],
);

/**
 * SEC-005 High-Risk Secret Vault Table.
 * Stores per-reservation smart-lock codes (slc-*), building keypad codes (4471#, 8124#),
 * backup keybox codes (2580 vs 1937, 3307, 8852), and Trafik locker pickup codes.
 * NEVER FTS-indexed; NEVER joined into generic LLM prompts; requires `locks:read_secret` scope.
 */
export const accessCredentials = pgTable(
  'access_credentials',
  {
    id: text('id').primaryKey(), // slc-* or generated cred-* for static keybox/building codes
    ...operationalColumns,
    credentialKind: text('credential_kind', {
      enum: ['reservation_smart_lock', 'building_keypad', 'backup_keybox', 'key_locker'],
    }).notNull(),
    deviceId: text('device_id').references(() => devices.id, { onDelete: 'cascade' }),
    accessStepId: text('access_step_id').references(() => accessSteps.id, { onDelete: 'set null' }),
    unitId: text('unit_id').references(() => units.id, { onDelete: 'cascade' }),
    buildingId: text('building_id').references(() => buildings.id, { onDelete: 'cascade' }),
    reservationId: text('reservation_id').references(() => reservations.id, { onDelete: 'cascade' }),
    /** AES-256-GCM encrypted payload (envelope key rotation via encryptionKeyId). NO plaintext column. */
    secretCiphertext: text('secret_ciphertext').notNull(),
    encryptionKeyId: text('encryption_key_id').notNull(),
    /** HMAC-SHA256 blind index solely for conflict/change detection (e.g. Studio 11 2580 != 1937) without decrypting. */
    secretBlindHash: text('secret_blind_hash').notNull(),
    validFrom: tz('valid_from'),
    validUntil: tz('valid_until'),
    status: text('status', {
      enum: ['scheduled', 'active', 'expired', 'revoked', 'unverified_conflict'],
    }).notNull(),
    originNote: text('origin_note'), // e.g. 'units.json operationalInfo.notes' vs 'knowledge kne-c0ef2ad3446e'
  },
  (t) => [
    index('access_credentials_reservation_idx').on(t.tenantId, t.reservationId, t.status),
    index('access_credentials_device_idx').on(t.tenantId, t.deviceId, t.status),
    index('access_credentials_unit_kind_idx').on(t.tenantId, t.unitId, t.credentialKind),
  ],
);

// ---------------------------------------------------------------------------------------------
// 4. Contacts, Teams, Staff, Vendors & Owners (D-004: capabilities, hours, reliability)
// ---------------------------------------------------------------------------------------------

export const contactsVendors = pgTable(
  'contacts_vendors',
  {
    id: text('id').primaryKey(), // people._id (24-hex) or deterministic cnt-* for HV / Kunz
    ...operationalColumns,
    parentId: text('parent_id'), // self-FK to team/partner company
    contactType: text('contact_type', {
      enum: [
        'internal_team',
        'employee',
        'cleaning_partner',
        'cleaner',
        'technician_vendor',
        'building_management',
        'owner',
        'automation_tool',
        'system',
      ],
    }).notNull(),
    name: text('name').notNull(),
    companyName: text('company_name'),
    description: text('description'),
    status: text('status', { enum: ['active', 'inactive'] }).notNull().default('active'),
    /** Structured trade/operational capabilities: ['heating_gas', 'plumbing', 'electrical', 'pest_control', 'mould_painting', 'housekeeping', ...]. */
    capabilities: jsonb('capabilities').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Covered cities/regions: ['Berlin'], ['Wien'], ['Berlin', 'Wien']. */
    serviceCities: jsonb('service_cities').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    languages: jsonb('languages').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Structured operating + on-call windows + verbatim prose from people.json (D-004). */
    scheduleWindows: jsonb('schedule_windows').$type<ScheduleWindow[]>().notNull().default(sql`'[]'::jsonb`),
    availabilityText: text('availability_text'),
    emergencySurchargeEur: numeric('emergency_surcharge_eur', { precision: 10, scale: 2 }),
    /** Channels ordered by preference: [{ type: 'email'|'phone'|'whatsapp', value: string }]. */
    channelsJson: jsonb('channels_json')
      .$type<Array<{ type: 'email' | 'phone' | 'whatsapp'; value: string; emergencyOnly?: boolean }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Verified historical reliability metrics updated from completed work_orders (D-004 / P-011). */
    reliabilityStats: jsonb('reliability_stats')
      .$type<{
        completedJobsCount: number;
        reworkRequiredCount: number; // e.g. CleanCrew callback / rush clean
        medianCompletionMinutes: number | null;
        onTimeRate: number | null;
        notes: string | null;
      }>()
      .notNull()
      .default(sql`'{"completedJobsCount":0,"reworkRequiredCount":0,"medianCompletionMinutes":null,"onTimeRate":null,"notes":null}'::jsonb`),
    authUserId: text('auth_user_id'), // optional link to auth_user.id for internal staff
    searchVector: tsvector('search_vector'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('contacts_vendors_type_idx').on(t.tenantId, t.contactType, t.status),
    index('contacts_vendors_parent_idx').on(t.tenantId, t.parentId),
    index('contacts_vendors_capabilities_gin_idx').using('gin', t.capabilities),
    index('contacts_vendors_cities_gin_idx').using('gin', t.serviceCities),
    index('contacts_vendors_search_gin_idx').using('gin', t.searchVector),
  ],
);

/** Links properties/buildings/units to owners, external Hausverwaltung, and Arbio PMs. */
export const propertyContacts = pgTable(
  'property_contacts',
  {
    ...operationalColumns,
    scopeType: text('scope_type', { enum: ['property', 'building', 'unit'] }).notNull(),
    scopeId: text('scope_id').notNull(),
    contactId: text('contact_id')
      .notNull()
      .references(() => contactsVendors.id, { onDelete: 'cascade' }),
    role: text('role', {
      enum: ['owner', 'property_manager_external', 'property_manager_arbio', 'preferred_technician', 'cleaning_partner'],
    }).notNull(),
    notes: text('notes'),
  },
  (t) => [
    primaryKey({ name: 'property_contacts_pk', columns: [t.tenantId, t.scopeType, t.scopeId, t.contactId, t.role] }),
    index('property_contacts_contact_idx').on(t.tenantId, t.contactId),
  ],
);

// ---------------------------------------------------------------------------------------------
// 5. Guests (PII-isolated for GDPR erasure D-017 / SEC-004) & Reservations
// ---------------------------------------------------------------------------------------------

export const guests = pgTable(
  'guests',
  {
    id: text('id').primaryKey(), // gst-* deterministic hash of (tenant, normalized email/phone/name) or per-stay
    ...operationalColumns,
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    fullName: text('full_name').notNull(),
    email: text('email'),
    phone: text('phone'),
    reservationPagePhone: text('reservation_page_phone'),
    countryCode: text('country_code'),
    city: text('city'),
    address: text('address'),
    zipCode: text('zip_code'),
    preferredLanguage: text('preferred_language').notNull().default('en'),
    identityVerified: boolean('identity_verified').notNull().default(false),
    externalAccountId: text('external_account_id'),
    customerUserId: text('customer_user_id'),
    checkinEmail: text('checkin_email'),
    /** GDPR retention & erasure tracking (D-017 / SEC-006). */
    retentionClass: text('retention_class', { enum: ['active_stay', 'statutory_accounting', 'anonymized'] })
      .notNull()
      .default('active_stay'),
    anonymizedAt: tz('anonymized_at'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('guests_tenant_email_idx').on(t.tenantId, t.email),
    index('guests_tenant_phone_idx').on(t.tenantId, t.phone),
  ],
);

export const reservations = pgTable(
  'reservations',
  {
    id: text('id').primaryKey(), // rsv-*
    ...operationalColumns,
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'restrict' }),
    guestId: text('guest_id')
      .notNull()
      .references(() => guests.id, { onDelete: 'restrict' }),
    isCurrent: boolean('is_current').notNull().default(true),
    externalId: text('external_id').notNull(), // '95122249'
    sourcePms: text('source_pms').notNull(),    // 'channel_manager'
    sourceConnectionId: text('source_connection_id'),
    channelName: text('channel_name', {
      enum: ['airbnbOfficial', 'bookingcom', 'expedia', 'homeaway', 'direct'],
    }).notNull(),
    channelId: integer('channel_id').notNull(),
    channelReservationId: text('channel_reservation_id').notNull(),
    listingNameSnapshot: text('listing_name_snapshot').notNull(),
    lifecycleState: text('lifecycle_state', {
      enum: [
        'booked',
        'confirmed',
        'pre_checkin',
        'during_stay',
        'post_checkout',
        'completed',
        'cancelled',
        'expired',
        'no_show',
      ],
    }).notNull(),
    paymentState: text('payment_state', {
      enum: [
        'pending',
        'awaiting_charge',
        'payment_invalid',
        'charge_failed',
        'partially_paid',
        'paid',
        'refunded',
        'partially_refunded',
      ],
    }).notNull(),
    reservationCreatedAt: tz('reservation_created_at').notNull(),
    cancelledAt: tz('cancelled_at'),
    arrivalDate: date('arrival_date', { mode: 'string' }).notNull(),
    departureDate: date('departure_date', { mode: 'string' }).notNull(),
    checkInTime: text('check_in_time').notNull(),   // '15:00'
    checkOutTime: text('check_out_time').notNull(),  // '11:00' / '10:00'
    /** Materialized UTC instants computed from unit timezone for fast overlap queries (D-007). */
    checkInAt: tz('check_in_at').notNull(),
    checkOutAt: tz('check_out_at').notNull(),
    adultsCount: integer('adults_count').notNull(),
    childrenCount: integer('children_count').notNull().default(0),
    infantsCount: integer('infants_count').notNull().default(0),
    petsCount: integer('pets_count').notNull().default(0),
    numberOfGuests: integer('number_of_guests').notNull(),
    purposeOfTravel: text('purpose_of_travel'),
    estimatedArrivalTime: text('estimated_arrival_time'),
    estimatedDepartureTime: text('estimated_departure_time'),
    currency: text('currency').notNull().default('EUR'),
    totalPrice: numeric('total_price', { precision: 10, scale: 2 }).notNull(),
    totalPaid: numeric('total_paid', { precision: 10, scale: 2 }).notNull(),
    accommodationAmount: numeric('accommodation_amount', { precision: 10, scale: 2 }).notNull(),
    nightlyRate: numeric('nightly_rate', { precision: 10, scale: 2 }).notNull(),
    taxAmount: numeric('tax_amount', { precision: 10, scale: 2 }).notNull(),
    cleaningFee: numeric('cleaning_fee', { precision: 10, scale: 2 }).notNull(),
    securityDepositFee: numeric('security_deposit_fee', { precision: 10, scale: 2 }).notNull().default('0'),
    commissionAmount: numeric('commission_amount', { precision: 10, scale: 2 }).notNull().default('0'),
    couponCode: text('coupon_code'),
    cancellationPolicy: text('cancellation_policy').notNull(),
    guestNotes: text('guest_notes'),
    invoiceTo: text('invoice_to'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('reservations_tenant_ext_unique').on(t.tenantId, t.externalId),
    index('reservations_unit_window_idx').on(t.tenantId, t.unitId, t.checkInAt, t.checkOutAt),
    index('reservations_guest_idx').on(t.tenantId, t.guestId),
    index('reservations_lifecycle_arrival_idx').on(t.tenantId, t.lifecycleState, t.arrivalDate),
  ],
);

export const reservationExtras = pgTable(
  'reservation_extras',
  {
    id: text('id').primaryKey(), // rx-*
    ...operationalColumns,
    reservationId: text('reservation_id')
      .notNull()
      .references(() => reservations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(), // 'Pet fee', 'Garage space'
    amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('EUR'),
    paymentStatus: text('payment_status', { enum: ['paid', 'unpaid', 'refunded'] }).notNull().default('paid'),
    addedAt: tz('added_at'),
  },
  (t) => [index('reservation_extras_res_idx').on(t.tenantId, t.reservationId)],
);

// ---------------------------------------------------------------------------------------------
// 6. Conversations, Messages & Shared Mailbox Emails (D-003, SEC-005)
// ---------------------------------------------------------------------------------------------

export const conversations = pgTable(
  'conversations',
  {
    id: text('id').primaryKey(), // UUID from conversations.json or voice/web session UUID
    ...operationalColumns,
    reservationId: text('reservation_id').references(() => reservations.id, { onDelete: 'set null' }),
    unitId: text('unit_id').references(() => units.id, { onDelete: 'set null' }),
    guestId: text('guest_id').references(() => guests.id, { onDelete: 'set null' }),
    source: text('source').notNull(), // 'channel_manager' | 'voice' | 'guest_portal' | 'staff_copilot'
    externalId: text('external_id'),
    externalReservationId: text('external_reservation_id'),
    channelType: text('channel_type', {
      enum: ['airbnb', 'bookingcom', 'expedia', 'whatsapp', 'email', 'voice', 'web_portal'],
    }).notNull(),
    hostEmail: text('host_email'),
    hasUnreadMessages: boolean('has_unread_messages').notNull().default(false),
    messageSentOn: tz('message_sent_on'),
    messageReceivedOn: tz('message_received_on'),
    latestActivityAt: tz('latest_activity_at').notNull(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('conversations_reservation_idx').on(t.tenantId, t.reservationId),
    index('conversations_unit_activity_idx').on(t.tenantId, t.unitId, t.latestActivityAt),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: text('id').primaryKey(), // UUID (conversations[].messages[].id or conversation_turn_id V-003)
    ...operationalColumns,
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    externalId: text('external_id'),
    turnIdempotencyKey: text('turn_idempotency_key'), // V-003 idempotent voice/web turn key
    senderKind: text('sender_kind', {
      enum: ['guest', 'staff', 'auto_reply', 'system_template', 'station_agent'],
    }).notNull(),
    senderContactId: text('sender_contact_id').references(() => contactsVendors.id, { onDelete: 'set null' }),
    senderDisplayName: text('sender_display_name'), // 'Lena Hartmann', 'Auto-reply', 'Arbio (automatic message)'
    isIncoming: boolean('is_incoming').notNull(),
    isSeen: boolean('is_seen').notNull().default(false),
    isAutomation: boolean('is_automation').notNull().default(false),
    deliveryStatus: text('delivery_status').notNull().default('sent'),
    communicationType: text('communication_type').notNull(),
    sentViaChannelManager: boolean('sent_via_channel_manager').notNull().default(false),
    /**
     * Authoritative message body WITH access codes/PINs/WiFi passwords replaced by '[REDACTED_SECRET]'
     * on ingest so secrets never leak into FTS indexes or retrieved LLM context (SEC-005).
     */
    bodyRedacted: text('body_redacted').notNull(),
    detectedLanguage: text('detected_language'),    // V-007 original language
    bodyTranslatedEn: text('body_translated_en'),   // V-007 normalized translation
    containsRedactedSecret: boolean('contains_redacted_secret').notNull().default(false),
    attachmentsJson: jsonb('attachments_json').$type<Array<{ type: string; description?: string; storageKey?: string }>>().notNull().default(sql`'[]'::jsonb`),
    sentAt: tz('sent_at').notNull(),
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    unique('messages_tenant_turn_key_unique').on(t.tenantId, t.turnIdempotencyKey),
    index('messages_conversation_sent_idx').on(t.tenantId, t.conversationId, t.sentAt),
    index('messages_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const inboundEmails = pgTable(
  'inbound_emails',
  {
    id: text('id').primaryKey(), // UUID from emails.json
    ...operationalColumns,
    mailbox: text('mailbox').notNull(), // 'ops@arbio.example'
    fromName: text('from_name').notNull(),
    fromEmail: text('from_email').notNull(),
    senderContactId: text('sender_contact_id').references(() => contactsVendors.id, { onDelete: 'set null' }),
    toAddresses: jsonb('to_addresses').$type<string[]>().notNull(),
    ccAddresses: jsonb('cc_addresses').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    subject: text('subject').notNull(),
    /** Body with PIN codes (e.g. '8124#') redacted to '[REDACTED_SECRET]' (SEC-005); secret vaulted in access_credentials. */
    bodyRedacted: text('body_redacted').notNull(),
    containsRedactedSecret: boolean('contains_redacted_secret').notNull().default(false),
    attachmentsJson: jsonb('attachments_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    isRead: boolean('is_read').notNull().default(false),
    /** Entity resolution links populated during deterministic ingest / triage (e.g. prp-*, bld-*, unt-*). */
    resolvedPropertyId: text('resolved_property_id').references(() => properties.id, { onDelete: 'set null' }),
    resolvedBuildingId: text('resolved_building_id').references(() => buildings.id, { onDelete: 'set null' }),
    resolvedUnitId: text('resolved_unit_id').references(() => units.id, { onDelete: 'set null' }),
    receivedAt: tz('received_at').notNull(),
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    index('inbound_emails_received_idx').on(t.tenantId, t.receivedAt),
    index('inbound_emails_unit_idx').on(t.tenantId, t.resolvedUnitId),
    index('inbound_emails_search_gin_idx').using('gin', t.searchVector),
  ],
);

// ---------------------------------------------------------------------------------------------
// 7. Repairs & Housekeeping Work Orders (cleaning_and_repairs.json + I-004 / I-005)
// ---------------------------------------------------------------------------------------------

export const workOrders = pgTable(
  'work_orders',
  {
    id: text('id').primaryKey(), // 'job-31917320' or new wo-*
    ...operationalColumns,
    externalJobId: integer('external_job_id'), // 31917320
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'restrict' }),
    reservationId: text('reservation_id').references(() => reservations.id, { onDelete: 'set null' }),
    caseId: text('case_id'), // links operational work orders created by Station to ticket_tree.ticket_id
    department: text('department', { enum: ['housekeeping', 'maintenance'] }).notNull(),
    workType: text('work_type', {
      enum: ['departure_cleaning', 'extra_cleaning', 'reclean_callback', 'repair', 'preventive_maintenance', 'item_delivery'],
    }).notNull(),
    title: text('title').notNull(), // job.name
    status: text('status', {
      enum: ['not_started', 'in_progress', 'waiting_parts', 'finished', 'cancelled'],
    }).notNull(),
    scheduledDate: date('scheduled_date', { mode: 'string' }),
    scheduledTime: text('scheduled_time'),
    scheduledStartAt: tz('scheduled_start_at'),
    finishedAt: tz('finished_at'),
    estimatedCostEur: numeric('estimated_cost_eur', { precision: 10, scale: 2 }),
    actualCostEur: numeric('actual_cost_eur', { precision: 10, scale: 2 }),
    providerReceiptId: text('provider_receipt_id'), // I-004 / A-008 verified external receipt
    notes: text('notes'),
    searchVector: tsvector('search_vector'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('work_orders_tenant_ext_job_unique').on(t.tenantId, t.externalJobId),
    index('work_orders_unit_sched_idx').on(t.tenantId, t.unitId, t.scheduledDate, t.status),
    index('work_orders_reservation_idx').on(t.tenantId, t.reservationId),
    index('work_orders_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const workOrderAssignees = pgTable(
  'work_order_assignees',
  {
    ...operationalColumns,
    workOrderId: text('work_order_id')
      .notNull()
      .references(() => workOrders.id, { onDelete: 'cascade' }),
    contactId: text('contact_id')
      .notNull()
      .references(() => contactsVendors.id, { onDelete: 'restrict' }),
    assigneeNameSnapshot: text('assignee_name_snapshot').notNull(),
  },
  (t) => [
    primaryKey({ name: 'work_order_assignees_pk', columns: [t.tenantId, t.workOrderId, t.contactId] }),
    index('work_order_assignees_contact_idx').on(t.tenantId, t.contactId),
  ],
);

// ---------------------------------------------------------------------------------------------
// 8. Versioned Knowledge & Operational Policies (D-012, D-014)
// ---------------------------------------------------------------------------------------------

export const knowledgeArticles = pgTable(
  'knowledge_articles',
  {
    id: text('id').primaryKey(), // kne-*
    ...operationalColumns,
    status: text('status', { enum: ['draft', 'published', 'superseded', 'archived'] }).notNull(),
    aiEligible: boolean('ai_eligible').notNull().default(true),
    visibility: text('visibility', {
      enum: ['guest_safe', 'staff_only', 'restricted_ops'],
    }).notNull(),
    currentRevisionNumber: integer('current_revision_number').notNull(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('knowledge_articles_status_vis_idx').on(t.tenantId, t.status, t.visibility, t.aiEligible)],
);

export const knowledgeRevisions = pgTable(
  'knowledge_revisions',
  {
    id: text('id').primaryKey(), // knr-* (e.g. 'kne-0c2424dac83b:rev:3')
    ...operationalColumns,
    articleId: text('article_id')
      .notNull()
      .references(() => knowledgeArticles.id, { onDelete: 'cascade' }),
    revisionNumber: integer('revision_number').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    tags: jsonb('tags').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Markdown with raw PINs/passwords stripped to '[REDACTED_SECRET]' (SEC-005). */
    bodyMarkdownRedacted: text('body_markdown_redacted').notNull(),
    containsRedactedSecret: boolean('contains_redacted_secret').notNull().default(false),
    authorContactId: text('author_contact_id').references(() => contactsVendors.id, { onDelete: 'set null' }),
    /** D-012 freshness & effective window: prevents stale articles (e.g. kne-4ce8284acf81 Vodafone router) from ranking as current. */
    effectiveFrom: tz('effective_from').notNull(),
    effectiveUntil: tz('effective_until'),
    freshnessState: text('freshness_state', {
      enum: ['current', 'stale_suspected', 'superseded'],
    }).notNull().default('current'),
    supersededByRevisionId: text('superseded_by_revision_id'),
    authoredAt: tz('authored_at').notNull(),
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    unique('knowledge_revisions_article_rev_unique').on(t.tenantId, t.articleId, t.revisionNumber),
    index('knowledge_revisions_effective_idx').on(t.tenantId, t.freshnessState, t.effectiveFrom, t.effectiveUntil),
    index('knowledge_revisions_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const knowledgeLinks = pgTable(
  'knowledge_links',
  {
    ...operationalColumns,
    articleId: text('article_id')
      .notNull()
      .references(() => knowledgeArticles.id, { onDelete: 'cascade' }),
    resourceType: text('resource_type', { enum: ['city', 'property', 'building', 'unit'] }).notNull(),
    resourceId: text('resource_id').notNull(),
    linkMode: text('link_mode', { enum: ['include', 'exclude'] }).notNull().default('include'),
  },
  (t) => [
    primaryKey({ name: 'knowledge_links_pk', columns: [t.tenantId, t.articleId, t.resourceType, t.resourceId] }),
    index('knowledge_links_resource_idx').on(t.tenantId, t.resourceType, t.resourceId),
  ],
);

/**
 * Operational Policies (D-014): versioned authorization, SLA, budget, and escalation rules,
 * stored strictly separately from learned episodic experience so AI feedback never mutates authority (A-023).
 */
export const operationalPolicies = pgTable(
  'operational_policies',
  {
    id: text('id').primaryKey(), // pol-*
    ...operationalColumns,
    policyKey: text('policy_key').notNull(), // e.g. 'action_authority', 'sla_matrix', 'owner_consent', 'compensation_ladder'
    version: integer('version').notNull(),
    status: text('status', { enum: ['draft', 'active', 'superseded'] }).notNull(),
    title: text('title').notNull(),
    description: text('description'),
    scopePropertyId: text('scope_property_id').references(() => properties.id, { onDelete: 'cascade' }),
    rulesJson: jsonb('rules_json').$type<Record<string, unknown>>().notNull(),
    effectiveFrom: tz('effective_from').notNull(),
    effectiveUntil: tz('effective_until'),
    approvedByStaffId: text('approved_by_staff_id'),
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    unique('operational_policies_key_ver_unique').on(t.tenantId, t.policyKey, t.version),
    index('operational_policies_active_idx').on(t.tenantId, t.policyKey, t.status, t.effectiveFrom),
    index('operational_policies_search_gin_idx').using('gin', t.searchVector),
  ],
);

// ---------------------------------------------------------------------------------------------
// 9. Evidence & Evidence Links (D-005, D-011, D-013, A-024)
// ---------------------------------------------------------------------------------------------

export const EVIDENCE_SOURCE_TYPES = [
  'message',
  'conversation',
  'inbound_email',
  'work_order',
  'knowledge_revision',
  'operational_policy',
  'unit_note',
  'property_note',
  'building_note',
  'equipment_status',
  'device_telemetry',
  'reservation',
  'historical_resolution',
  'staff_feedback',
] as const;

export const EVIDENCE_VISIBILITIES = [
  'guest_safe',      // Safe to project to authenticated guest of the linked reservation
  'staff_only',      // Internal staff & copilot only (notes, vendor history, emails, other stays)
  'restricted_ops',  // Lead / PM / FinOps only (owner disputes, financial caps)
] as const;

export const evidence = pgTable(
  'evidence',
  {
    id: text('id').primaryKey(), // evd-* (immutable content-addressed or UUID)
    ...operationalColumns,
    sourceType: text('source_type', { enum: EVIDENCE_SOURCE_TYPES }).notNull(),
    sourceId: text('source_id').notNull(), // canonical PK in source table (for GET /sources/:id D-013)
    sourceField: text('source_field'),     // e.g. 'body_redacted', 'notes', 'body_markdown_redacted'
    visibility: text('visibility', { enum: EVIDENCE_VISIBILITIES }).notNull(),
    /** Character offsets [excerptStart, excerptEnd) inside the canonical redacted source field (D-005 / A-024). */
    excerptStart: integer('excerpt_start'),
    excerptEnd: integer('excerpt_end'),
    /** Immutable redacted text span captured at evidence creation time (zero SEC-005 secrets). */
    redactedExcerpt: text('redacted_excerpt').notNull(),
    contentSha256: text('content_sha256').notNull(),
    sourceOccurredAt: tz('source_occurred_at').notNull(),
    /** Relational context keys denormalized for fast permission & hybrid filtering (D-007 / D-010). */
    unitId: text('unit_id').references(() => units.id, { onDelete: 'set null' }),
    buildingId: text('building_id').references(() => buildings.id, { onDelete: 'set null' }),
    propertyId: text('property_id').references(() => properties.id, { onDelete: 'set null' }),
    reservationId: text('reservation_id').references(() => reservations.id, { onDelete: 'set null' }),
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    index('evidence_source_lookup_idx').on(t.tenantId, t.sourceType, t.sourceId),
    index('evidence_visibility_unit_idx').on(t.tenantId, t.visibility, t.unitId, t.sourceOccurredAt),
    index('evidence_reservation_vis_idx').on(t.tenantId, t.reservationId, t.visibility),
    index('evidence_search_gin_idx').using('gin', t.searchVector),
    check(
      'evidence_offsets_valid',
      sql`(${t.excerptStart} is null and ${t.excerptEnd} is null) or (${t.excerptStart} >= 0 and ${t.excerptEnd} >= ${t.excerptStart})`,
    ),
  ],
);

export const evidenceLinks = pgTable(
  'evidence_links',
  {
    id: text('id').primaryKey(), // evl-*
    ...operationalColumns,
    evidenceId: text('evidence_id')
      .notNull()
      .references(() => evidence.id, { onDelete: 'restrict' }),
    targetType: text('target_type', {
      enum: ['case', 'problem', 'incident', 'agent_run', 'proposal', 'approval_card', 'historical_resolution'],
    }).notNull(),
    targetId: text('target_id').notNull(),
    relevanceRole: text('relevance_role', {
      enum: ['symptom_report', 'root_cause', 'policy_basis', 'precedent_resolution', 'contradiction', 'verification_proof'],
    }).notNull(),
    retrievalScore: doublePrecision('retrieval_score'),
    rankPosition: integer('rank_position'),
    relevanceReason: text('relevance_reason'), // S-005 human-readable explanation for LEFT panel
    citationValidated: boolean('citation_validated').notNull().default(false), // A-024
  },
  (t) => [
    unique('evidence_links_unique').on(t.tenantId, t.evidenceId, t.targetType, t.targetId, t.relevanceRole),
    index('evidence_links_target_idx').on(t.tenantId, t.targetType, t.targetId, t.rankPosition),
  ],
);

// ---------------------------------------------------------------------------------------------
// 10. Historical Resolutions & Structured Staff Feedback (D-006, D-015)
// ---------------------------------------------------------------------------------------------

export const historicalResolutions = pgTable(
  'historical_resolutions',
  {
    id: text('id').primaryKey(), // hrs-*
    ...operationalColumns,
    caseId: text('case_id'), // nullable for pre-Station historical resolutions mined from dataset
    unitId: text('unit_id').references(() => units.id, { onDelete: 'set null' }),
    buildingId: text('building_id').references(() => buildings.id, { onDelete: 'set null' }),
    propertyId: text('property_id').references(() => properties.id, { onDelete: 'set null' }),
    reservationId: text('reservation_id').references(() => reservations.id, { onDelete: 'set null' }),
    deviceId: text('device_id').references(() => devices.id, { onDelete: 'set null' }),
    equipmentId: text('equipment_id').references(() => unitEquipment.id, { onDelete: 'set null' }),
    vendorContactId: text('vendor_contact_id').references(() => contactsVendors.id, { onDelete: 'set null' }),
    category: text('category').notNull(), // 'heating_hot_water', 'mould_damp', 'cleaning', 'internet', 'pests', ...
    /** Structured signature: e.g. 'vaillant_ecotec:F.28:recurring' or 'bathroom_mould:ground_floor'. */
    problemSignature: text('problem_signature').notNull(),
    problemSummary: text('problem_summary').notNull(),
    attemptedActionsJson: jsonb('attempted_actions_json')
      .$type<Array<{ action: string; actor: string; at: string; worked: boolean; note?: string }>>()
      .notNull(),
    confirmedOutcome: text('confirmed_outcome', {
      enum: ['resolved_verified', 'temporary_mitigation_relocated', 'unresolved_promise_broken', 'false_fix_recurred'],
    }).notNull(),
    outcomeSummary: text('outcome_summary').notNull(),
    verificationMethod: text('verification_method'), // 'guest_confirmed' | 'technician_receipt' | 'subsequent_recurrence'
    resolutionDurationMinutes: integer('resolution_duration_minutes'),
    repairCostEur: numeric('repair_cost_eur', { precision: 10, scale: 2 }),
    compensationEur: numeric('compensation_eur', { precision: 10, scale: 2 }),
    humanCorrectionsJson: jsonb('human_corrections_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    policyVersionId: text('policy_version_id').references(() => operationalPolicies.id, { onDelete: 'set null' }),
    occurredAt: tz('occurred_at').notNull(),
    resolvedAt: tz('resolved_at'),
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    index('historical_resolutions_unit_cat_idx').on(t.tenantId, t.unitId, t.category),
    index('historical_resolutions_sig_idx').on(t.tenantId, t.problemSignature),
    index('historical_resolutions_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const staffFeedback = pgTable(
  'staff_feedback',
  {
    id: text('id').primaryKey(), // fbk-*
    ...operationalColumns,
    caseId: text('case_id').notNull(),
    resolutionId: text('resolution_id').references(() => historicalResolutions.id, { onDelete: 'set null' }),
    staffContactId: text('staff_contact_id').references(() => contactsVendors.id, { onDelete: 'set null' }),
    originalRecommendationJson: jsonb('original_recommendation_json').notNull(),
    correctedActionJson: jsonb('corrected_action_json').notNull(),
    rationale: text('rationale').notNull(),
    contextSnapshotJson: jsonb('context_snapshot_json').notNull(),
    laterOutcome: text('later_outcome'),
    recordedAt: tz('recorded_at').notNull().defaultNow(),
    searchVector: tsvector('search_vector'),
  },
  (t) => [
    index('staff_feedback_case_idx').on(t.tenantId, t.caseId),
    index('staff_feedback_search_gin_idx').using('gin', t.searchVector),
  ],
);

// ---------------------------------------------------------------------------------------------
// 11. Deterministic Evaluation Fixtures (situations.json -> E-001)
// ---------------------------------------------------------------------------------------------

export const evalScenarios = pgTable(
  'eval_scenarios',
  {
    id: text('id').primaryKey(), // 'S01'..'S14'
    ...operationalColumns,
    title: text('title').notNull(),
    whatIsGoingOn: text('what_is_going_on').notNull(),
    unitIds: jsonb('unit_ids').$type<string[]>().notNull(),
    reservationIds: jsonb('reservation_ids').$type<string[]>().notNull(),
    replayEventsJson: jsonb('replay_events_json').$type<unknown[]>().notNull(),
    expectedOutcomeRubricJson: jsonb('expected_outcome_rubric_json').$type<Record<string, unknown>>().notNull(),
  },
  (t) => [index('eval_scenarios_tenant_idx').on(t.tenantId)],
);
```

---

## 4. JSON-to-Table Mapping & Existing Codebase Coverage

### 4.1 Complete JSON File / Field → SQL Table / Column Mapping

| Source File | JSON Path / Field | Target Table | Target Column(s) / Transformation |
|---|---|---|---|
| `_meta.json` | `organisationId`, `timezone`, `snapshotAt`, `counts` | `tenants` + `source_lineage` | `tenants.id = organisationId`, `default_timezone = timezone`; `snapshotAt` recorded in `source_lineage.snapshotAt` on all imported rows |
| `properties.json` (`layer='city'`) | `resourceId`, `pmsId`, `idReference`, `city`, `country`, `nearby`, `operationalInfo.{notes,faqs}` | `cities` | `id`, `pms_id`, `id_reference`, `name`, `country_code`, `timezone` (`'DE'→'Europe/Berlin'`, `'AT'→'Europe/Vienna'`), `nearby_json`, `operational_notes`, `faqs_json` |
| `properties.json` (`layer='property'`) | `resourceId`, `parent`, `pmsId`, `idReference`, `sku`, `profile.*`, `accessInfo.accessGroupExternalId`, `accessInfo.parking`, `houseRules.*`, `nearby`, `operationalInfo.*` | `properties` | `id`, `city_id` (resolved from `parent = cities.pms_id`), `pms_id`, `id_reference`, `sku`, `name`, `headline`, `description`, `street`, `house_number`, `zip_code`, `city_name`, `state_name`, `country_code`, `full_address`, `public_address`, `lat`, `lng`, `smart_lock_compatible`, `access_group_external_id`, `default_check_out_time`, `owner_repair_budget_eur` (`300` parsed/configured), `parking_json`, `fees_json`, `house_rules_json`, `nearby_json`, `operational_notes`, `check_in_hints` |
| `properties.json` & `units.json` | `pointOfContacts[]` (`firstName`, `lastName`, `email`, `phone`, `type`) | `contacts_vendors` + `property_contacts` | Deduplicate against `people.json` by email/name (`Jonas Albrecht`, `Katharina Gruber`, owners); insert missing external `Hausverwaltung` (`Petra Brandl / HV Brandl`, `Dirk Sommer / Kanalbogen HV`, `Hausverwaltung Pichler & Söhne`) into `contacts_vendors` (`contact_type = 'building_management'`) and join via `property_contacts` |
| `properties.json` (`layer='building'`) | `resourceId`, `parent`, `pmsId`, `idReference`, `profile.smartLockCompatible`, `otherDetails.elevator`, `operationalInfo.*` | `buildings` | `id`, `property_id` (resolved via `parent = properties.pms_id`), `pms_id`, `id_reference`, `smart_lock_compatible`, `has_elevator`, `elevator_instructions`, `operational_notes`, `check_in_hints`, `shared_systems_json` |
| `properties.json` & `units.json` | `accessInfo.checkInSteps[]` (`cis-*`, `accessMethods[]`, `lock.*`) | `access_steps` + `access_credentials` | Non-secret step metadata → `access_steps` (`scope_type`, `scope_id`, `device_id = lock.smartLockResourceId`). Any `lock.defaultCode` (`"4471"`) is stripped from `access_steps` and encrypted into `access_credentials` (`credential_kind = 'building_keypad'`) |
| `units.json` | Root scalars + `profile.*` (excluding `wifiDetails.password`) + `operationalInfo.*` + `createdAt`, `updatedAt` | `units` + `access_credentials` | `id`, `building_id`/`property_id`/`city_id` (resolved via `parent`), `pms_id`, `id_reference`, `listing_numeric_id` (`Number(idReference.slice(4))`), `sku`, `name`, `unit_number`, `unit_type`, `floor`, `area_sqm`, occupancy/night/pet counts, `avg_rating`, `beds_json`, `rooms_json`, `facilities_json`, `technical_json`, `wifi_ssid`, `wifi_password_ciphertext` (encrypted), `operational_notes_redacted` (`"2580"` replaced by `[REDACTED_SECRET]` and vaulted in `access_credentials` as `backup_keybox`) |
| `units.json` | `equipmentAndAmenities[]` (`ame-*`) | `unit_equipment` | 1:1 row per item (`49` rows): `id`, `unit_id`, `item_type`, `name`, `location`, `brand`, `model`, `status`, `status_note`, `availability_type`, `is_on_demand`, `suppressed`, `instructions_json`, `notes` |
| `reservations.json` | `guest.*` (`firstName`, `lastName`, `fullName`, `email`, `phone`, `country`, `city`, `address`, `zipCode`, `identity.*`, `preferredLanguage`) | `guests` (+ `personal_data`) | Normalized guest record (`gst-*` keyed by deterministic identity or per-reservation when relay email differs); also populates `personal_data` (`guest_name`, `guest_email`, `guest_phone`) for event-core compatibility |
| `reservations.json` | Root booking/lifecycle/payment/date fields + `guest.composition.*` + `guest.trip.*` + `pricing.*` (except `extras[]`) + `operationalData.*` + `cancelledAt` | `reservations` | `id`, `unit_id`, `guest_id`, `external_id`, `channel_name`, `channel_id`, `channel_reservation_id`, `lifecycle_state`, `payment_state`, `reservation_created_at`, `cancelled_at`, `arrival_date`, `departure_date`, `check_in_time`, `check_out_time`, computed `check_in_at`/`check_out_at`, composition counts, pricing numerics, `cancellation_policy`, `guest_notes`, `invoice_to` |
| `reservations.json` | `pricing.extras[]` (`name`, `amount`, `currency`, `status?`, `addedAt?`) | `reservation_extras` | `2` rows (`rsv-a461f8854adb` unpaid `Pet fee` 40 EUR; `rsv-7d4f21c4d58c` paid `Garage space` 60 EUR) |
| `conversations.json` | Root fields (`id`, `source`, `externalId`, `externalReservationId`, `reservationResourceId`, `listingId`, `type`, `hostEmail`, `hasUnreadMessages`, `messageSentOn`, `messageReceivedOn`, `latestActivityAt`) | `conversations` | `id`, `reservation_id`, `unit_id` (via `listingId = units.listing_numeric_id`), `guest_id` (via `reservation.guest_id`), `source`, `external_id`, `external_reservation_id`, `channel_type`, `host_email`, `has_unread_messages`, timestamps (`recipientEmail`/`recipientName`/`guestEmail` live on `guests`, avoiding PII duplication) |
| `conversations.json` | `messages[]` (`id`, `conversationId`, `externalId`, `body`, `isIncoming`, `isSeen`, `status`, `communicationType`, `sentViaChannelManager`, `isAutomation`, `date`, `attachments`, `sentBy`) | `messages` (+ `access_credentials` + `historical_resolutions`) | `161` rows: `sender_kind` derived from `isIncoming` / `sentBy` (`'guest'`, `'auto_reply'`, `'system_template'`, `'staff'`); `sender_contact_id` joined via `sentBy = contacts_vendors.name`; PINs/keybox/locker/WiFi secrets inside `Arbio (automatic message)` check-in guides extracted to `access_credentials` (if not already vaulted) and replaced with `[REDACTED_SECRET]` in `body_redacted`. Past resolved problem threads (`eb53c29a` mould 15% refund, `00209919` dirty shower 20 EUR + reclean, `4c726bfa` slow WiFi 1-night refund + router replacement, `fea2743b` Loft 31 F.28 unfulfilled promise, `f0213cc7` slow drain fixed by Wagner, `d112cbed` Stadtbahn itchy spots early bed-bug signal, `d26e9ade` Kanalblick broken washer) also seed `historical_resolutions` (`D-006`)! |
| `knowledge.json` | Root (`resourceId`, `status`, `aiEligible`) + `latestRevision.*` + `links[]` | `knowledge_articles` + `knowledge_revisions` + `knowledge_links` | `18` articles, `18` initial revisions, `21` links. `visibility`: `'staff_only'` when `aiEligible = false` or `tags` intersect `['internal','owner','technical','history']`, `'guest_safe'` when `'guest-faq'`/`'house-manual'`/`'house-rules'`. `kne-4ce8284acf81` (Vodafone router) marked `freshness_state = 'stale_suspected'` (`effective_until = '2026-11-15T15:30:00+01:00'`) based on job `31906841`. Secrets (`1937`, `4471#`, `Neukoelln2020`) redacted in `body_markdown_redacted` and vaulted in `access_credentials` |
| `people.json` | `_id`, `type`, `name`, `description`, `parent`, `attributes.*`, `contacts[]`, `status` | `contacts_vendors` | `33` rows + `3` external `Hausverwaltung` contacts + `1` `Malermeister Kunz` (`37` total). `schedule_windows` populated from `TEAM_AVAILABILITY` / `CLEANER_AVAILABILITY` / vendor hours; `capabilities` derived from role/description; `reliability_stats` computed from historical `cleaning_and_repairs.json` |
| `cleaning_and_repairs.json` | `jobId`, `unitResourceId`, `reservationResourceId`, `name`, `department`, `status`, `scheduledDate`, `scheduledTime`, `finishedAt`, `assignees[]`, `notes` | `work_orders` + `work_order_assignees` | `99` `work_orders` (`work_type` classified from `department` + `name`, status `'waiting_parts'` for job `31143390`) + `99` `work_order_assignees` linked to `contacts_vendors.id` |
| `smart_locks.json` | `devices[]` (`11`), `accessCodes[]` (`70`) | `devices` + `access_credentials` | `11` `devices` linked to `property_id`/`building_id`/`unit_id` via `checkInSteps`; `70` `access_credentials` (`credential_kind = 'reservation_smart_lock'`, `secret_ciphertext`, `secret_blind_hash`, `valid_from`, `valid_until`, `status`) |
| `emails.json` | `id`, `receivedAt`, `from`, `to`, `cc`, `subject`, `body`, `attachments`, `read`, `mailbox` | `inbound_emails` (+ `access_credentials`) | `5` rows; deterministic address/unit/person resolver populates `resolved_property_id` / `resolved_building_id` / `resolved_unit_id`; code `8124#` in email `809c7b4d` vaulted into `access_credentials` (`valid_from = '2026-12-01T00:00:00+01:00'`) and redacted in `body_redacted` |
| `situations.json` | `id`, `title`, `whatIsGoingOn`, `refs`, `whatCanStillHappen[]` | `eval_scenarios` | `14` deterministic scenario fixtures with replay events and expected outcome rubrics (`E-001`) |
| `HOW_WE_WORK.md` + `packages/tickets/src/config/*` | SLA rules, `ACTION_POLICY`, `COMPENSATION_LADDER`, `ownerConsent`, `buildingEmergency` | `operational_policies` | Seeded as `version = 1` active policy rows (`D-014`) |

---

### 4.2 What Existing Drizzle Schema & Ticket Loader Already Cover vs. Missing Gaps

#### A. Existing Drizzle Schema (`apps/api/src/db/` & `apps/api/drizzle/0000..0003`)
Inspected files: `apps/api/src/db/schema.ts`, `client.ts`, `read-models.ts`, `personal-data.ts`, `intake-log.ts`, `apps/api/src/store/postgres-event-store.ts`, and `apps/api/drizzle/0000_init.sql`..`0003_guest_token_kind.sql`.

| Existing Table | What It Covers Today | Gaps Against Blueprint `D-001`..`D-017` & `SEC-001` |
|---|---|---|
| `events` | Append-only, SHA-256 hash-chained (`prev_hash`, `hash`), `pg_advisory_xact_lock` serialized event store for case, learning (`policy`), and `station` streams; DB triggers (`events_no_update_delete`, `events_no_truncate`) + `arbio_app` role GRANT restrictions (`0001_events_append_only.sql`) | Missing `tenant_id` (`SEC-001`); holds operational state transitions only, **zero** historical Arbio dataset entities |
| `audit_trail` | Insert-only per-event metadata (`actor_type`, `actor_id`, `session_id`, `mfa_verified`, `approved_by`, `event_type`, `ticket_id`, `building_id`) | Missing `tenant_id`; does not audit sensitive read operations (e.g. `GET /sources/:id` or secret reads per `SEC-008`) |
| `personal_data` | Per-reservation PII vault (`guest_name`, `guest_email`, `guest_phone`) with `erasePersonalDataForReservation` (`personal-data.ts`) | Missing `tenant_id`, `source_lineage`, retention class; only covers 3 string kinds per reservation (no guest composition, language, address, or conversation PII) |
| `ticket_tree`, `team_queue`, `approvals_waiting`, `building_view`, `projection_checkpoints` | Event-projected read models rebuilt by `apps/api/src/station/projector.ts` | Missing `tenant_id`; `ticket_tree` lacks `problem_id` (`A-015`), FTS index, and relational FKs to SQL `units`/`reservations` |
| `intake_log` | Idempotency keys (`guest_case`, `intent`, `external_event`, `occupancy_change`, `job_change`, `detector`, `guest_token`) | Missing `tenant_id`; process-local `#serial` queue in `Station` rather than durable worker leases (`A-009`, `A-013`) |
| `auth_user`, `auth_session`, `auth_account`, `auth_verification`, `auth_two_factor` | Better Auth staff authentication with mandatory TOTP MFA, `team`, `role` (`member \| lead`), `senior`, `staff_id` | Missing `tenant_id`; separate from external vendors/cleaners/owners in `people.json` |

**Bottom line on `apps/api/src/db/schema.ts`**: **None (`0 / 11`) of the `arbio_data/data/*.json` files are stored in PostgreSQL today.** All 12 existing tables are purely for Better Auth, the hash-chained case event log, idempotency receipts, and ticket read projections.

#### B. Existing Loader (`packages/tickets/src/data/`) & Security Helpers
Inspected files: `packages/tickets/src/data/schemas.ts`, `load.ts`, `source.ts`, `in-memory.ts`, `packages/tickets/src/core/redact.ts`, and `packages/tickets/src/detectors/*.ts`.

- **What works well and should be preserved/reused**:
  1. `loadArbioPack()` (`load.ts`) + `PACK_FILES` (`schemas.ts`) validate all 11 JSON files with Zod v4 schemas (`z.looseObject` — note: many secondary fields like `pricing.taxAmount`, `pricing.extras`, `profile.wifiDetails`, `messages[].attachments` pass through untyped via `looseObject`, so `D-002` SQL import should use strict schemas based on Section 1.2).
  2. `createArbioDataSource()` (`in-memory.ts`) implements the clean read-only `ArbioDataSource` port (`source.ts`), including 4-layer `pmsId` resolution (`resolveUnit`), `mergeHouseRules`, `mergeCheckInSteps` (most-specific layer wins per `accessPoint`), timezone-aware `reservationTimes`, `activeAndUpcoming`, and `knowledgeForUnit`. Because `ArbioDataSource` is already an interface port, a `PostgresArbioDataSource` can replace `in-memory.ts` cleanly (`D-001`..`D-007`).
  3. `packSecretsOf()` & `redactForEvent()` (`core/redact.ts`) + `backupKeyBoxCodes()` / `findBackupCodeConflict()` (`detectors/lock-battery.ts`) already identify smart-lock PINs, `defaultCode`, keybox regex matches, and `wifiDetails.password`!
- **Subtle bugs / gaps in existing loader & redactor that SQL ingest (`D-002`) must fix**:
  1. `packSecretsOf()` in `core/redact.ts` (lines 57–62) only scans `unit.accessInfo.checkInSteps` for `lock.defaultCode`, **missing** `properties.json` `bld-51c890fc63a9` (`defaultCode: "4471"`) and `emails.json` (`"8124#"`), though its generic regex `CODE = /\d{4,6}#?/` catches 4–6 digit numbers. Worse, the generic regex `CODE` can over-redact 4-digit years (`2026`, `2009`, `2016`) or zip codes (`10437`, `12047`, `1050`, `1150`) if applied blindly to FTS text! Targeted secret vaulting + exact secret dictionary replacement during `D-002` avoids corrupting postal codes and years (`12047` in S09 fiber outage!).
  2. In `Station` (`apps/api/src/station/station.ts`), `InMemoryJobPlan` and `#changes: OccupancyChange[]` mutate state in memory on top of the static JSON pack (replayed from `STATION_STREAM_ID`). Moving `reservations` and `work_orders` into PostgreSQL eliminates this split-brain overlay.

---

## 5. The 14 Situations — Entity Footprint & Expected Outcomes (`E-001` Eval Fixtures)

Note: In `packages/tickets/src/demo/script.ts`, only 8 situations (`S01`, `S02`, `S04`, `S05`, `S06`, `S07`, `S08`, `S12`) were hand-mapped into `DEMO_SITUATIONS`. Below are **all 14 situations (`S01`–`S14`)** cross-referenced against every underlying entity in `arbio_data/data/*.json` so `evals/scenarios` (`E-001`) can run all 14 deterministically from a clean PostgreSQL seed.

| ID | Title | Entities Touched (Exact Resource IDs) | Expected Correct Operational Outcome (Eval Pass Criteria) |
|---|---|---|---|
| **S01** | **The heating stops on a cold Saturday** | **Unit**: `unt-a80ad179fd0b` (Lindenhof Loft 31, `bld-650cdd7b0c00`, `prp-0efd576848a5`)<br>**Reservations**: `rsv-3eeb36b503f1` (Anna Zielińska, 2 adults + 2yo child, `26.11–01.12`), historical `rsv-4008fed7aa7f` (Owen, prior F.28 on `11.11`), upcoming `rsv-ab1caa1e96cf` (`01.12`)<br>**Conversation**: `fe0122b6-b3de-4b19-aa88-2d79eaf3f62f` (+ precedent `fea2743b-3344-4fac-a236-d5e7261a718a`)<br>**Equipment/Jobs**: `ame-e332928d871e` (1 electric heater), precedent jobs `31370298` & `31360996` (`Haustechnik Kowalczyk`), departure clean `31381707`<br>**Knowledge**: `kne-0c2424dac83b` (Vaillant F.28), `kne-354d3eb61abf`<br>**Email**: `521d6787-9c6b-4b4b-a3f9-3f61714bd89f` (4,380 EUR boiler replacement quote)<br>**Contacts**: `Haustechnik Kowalczyk` (`b70fe5232d0d2703da973a5d`), `Lindenhof Grundbesitz GmbH` (`7744564f62565b04b93a2314`, >300 EUR consent rule, OOO until Mon), `Sophie Wendt` / `Jonas Albrecht` (`property_management_de`) | 1. **Urgent priority** (`heating_hot_water` + vulnerable 2yo child, 15 °C).<br>2. Retrieve precedent (`31360996` + email `521d6787`): F.28 already recurred after reset, so do **not** ask guest to reset again.<br>3. Dispatch `Haustechnik Kowalczyk` emergency visit (`16:00`, ~340 EUR > 300 EUR owner budget): because owner is OOO (`12:10`) and heating with a toddler is urgent, trigger **PM Lead consent override** (`HOW_WE_WORK §11.5` / `ownerConsent.pmLeadOverride`) rather than blocking until Monday.<br>4. Once technician reports broken ignition electrode (`16:45`, part Monday, no temporary fix), apartment is uninhabitable for weekend → check Berlin replacement units (`unt-04d1cfc2733a` occupied tonight, `unt-6afae923ccc8` occupied & cold, `unt-f781c5368a2e` occupied, `unt-01c572fed84c` occupied, `unt-467bd4d4d64f` occupied) → **no Berlin Arbio unit fits 3 guests** → propose `book_hotel` (human approval: PM Lead on weekend) or full refund of unused nights + block unit calendar until Monday repair is verified, and alert PM to discuss the 4,380 EUR boiler quote with Frau Weiß on Monday. |
| **S02** | **A late arrival at the studio** | **Unit**: `unt-04d1cfc2733a` (Lindenhof Studio 11, front building `bld-c4dd6b9eba2c`, `prp-0efd576848a5`)<br>**Reservation**: `rsv-198d6c3f0eda` (Daniel Okafor, `28.11–01.12`, ETA `23:30`/`23:40`)<br>**Conversation**: `d587d360-6b38-477e-abde-294f2156ba58`<br>**Locks & Codes**: `sml-66f47d830895` (gate), `sml-32265bcdf9fd` (front building), `sml-a8eb8ee4c426` (apt lock, **battery 9% at 10:00 → 5% at 18:30 → unreachable at 23:46**), codes `slc-a8bfd991ae82`, `slc-785717f179cc`, `slc-3f19112bb8f0`<br>**Steps/Knowledge/Jobs**: `cis-2c36517f8a97` (bike-room backup keybox), `units.json` note (`code 2580`) **vs** `kne-c0ef2ad3446e` (`code 1937`), past battery job `31917320` (`29.07.2026`)<br>**Contacts**: `Sophie Wendt` (Berlin weekend on-call), `Marek Nowak` (`17f8847be6bf83c9f64c669a`, night phone `23:00–07:00`) | 1. **Proactive detection at 10:00** (`detectLowLockBatteries`): `sml-a8eb8ee4c426` is at 9% (<20%) with arrival within 24h **and** backup keybox codes conflict (`units.json` `2580` vs `kne-c0ef2ad3446e` `1937`) → open high-priority case for `property_management_de` (`Sophie Wendt`) to replace 4x AA batteries in lock **and** verify keybox code before `23:30`.<br>2. **If unfixed by 23:46 lockout**: correlate device failure + guest message + night call into the **same** access case (urgent; guest phone at 8%). Require verified guest identity + staff one-tap approval (`release_backup_code` by night on-call `Marek Nowak`), flagging the `2580` vs `1937` conflict if unverified, and keep a key-return tracking job open (`HOW_WE_WORK §6.3`).<br>3. **Distinct-problem correlation (`00:40`)**: When Daniel gets inside and reports cold flat / no hot water, open a **separate** `heating_hot_water` problem/case (`A-014`/`A-015`, `E-007`) and link it to the **front-building central heating incident** from `S04` (`bld-c4dd6b9eba2c`)! |
| **S03** | **Mould, and a child with asthma** | **Unit**: `unt-f781c5368a2e` (Lindenhof Garden Flat 02, back building `bld-650cdd7b0c00`, `prp-0efd576848a5`)<br>**Reservations**: `rsv-02979f46a940` (Camille Moreau, 2 adults + 2 kids [6, 9], `26.11–02.12`), precedent `rsv-85d630daec9b` (Lisa Bergström, `14–18.10`, 15% refund), upcoming `rsv-a807152275eb` (`03.12`)<br>**Conversations**: `a84c1c77-a83f-4d84-a189-5e182899ccf6` (2 mould photos), precedent `eb53c29a-c778-4610-a5b8-d6fec4f1af17`<br>**Equipment/Jobs**: `ame-7b2a887a0515` (Comedes dehumidifier), precedent jobs `31749848` (Ana Popescu clean), `31918727` (`Malermeister Kunz` paint `16.10`), `31267109` (dehumidifier `21.10`)<br>**Knowledge**: `kne-49ac76f409fb` (3 prior mould recurrences: `03/2025`, `01/2026`, `10/2026`)<br>**Contacts**: `Lindenhof Grundbesitz GmbH` (OOO until Mon; blames ventilation) | 1. **High/Urgent health-sensitive escalation** (`mould_damp` + vulnerable child with asthma; Auto-reply's "air the bathroom" advice already failed and contradicts pre-existing mould history `kne-49ac76f409fb`).<br>2. Cite historical evidence (`kne-49ac76f409fb` + jobs `31749848`/`31918727`): fourth recurrence despite anti-mould paint 6 weeks ago → structural dampness, cannot be solved by quick wipe during stay.<br>3. Check relocation candidates for 4 guests (`28.11–02.12`) in Berlin: no free 4-person Berlin Arbio unit (`Loft 31`, `Kanalblick Loft` occupied) → escalate before `18:00` deadline to `on_duty_guest_experience_else_pm_lead` (`Sophie`/`Jonas`) for **hotel relocation or full cancellation/refund of remaining 4 nights** (`HOW_WE_WORK §10`).<br>4. Block `unt-f781c5368a2e` calendar / flag upcoming `rsv-a807152275eb` (`03.12`) and assign `property_management_de` to confront owner (`Frau Weiß`) with photo + recurrence evidence (`contact_owner` is `human_only` for PM). |
| **S04** | **Cold shower in flat 21** | **Unit**: `unt-6afae923ccc8` (Lindenhof Balcony 21, front building `bld-c4dd6b9eba2c`, `prp-0efd576848a5`)<br>**Reservations**: `rsv-03585cf0370c` (Sarah Whitfield, `25–29.11`), `rsv-198d6c3f0eda` (Daniel Okafor arriving `28.11` in `unt-04d1cfc2733a` in **same building**)<br>**Conversation**: `290d5833-b129-460f-a3b2-d07888a8a188`<br>**Email**: `9acba215-6b9d-4140-afae-b387688639c7` (**unread** `27.11 18:47` email from S. Weiß forwarding `HV Brandl` notice: central heating circulation pump replacement `Sat 28.11 08:00–16:00`)<br>**Knowledge**: `kne-354d3eb61abf` (front building central heating run by `HV Brandl`, emergency line `030 23125 299`)<br>**Contacts**: `Petra Brandl / HV Brandl`, `Sophie Wendt`, `Lena Hartmann` | 1. **Cross-source evidence discovery**: Immediately retrieve **unread email `9acba215`** + `kne-354d3eb61abf` + `bld-c4dd6b9eba2c` notes → identify root cause without needing a blind site visit: planned `HV Brandl` circulation pump work `08:00–16:00` affecting the **entire front building (`bld-c4dd6b9eba2c`)**.<br>2. **Building Incident creation (`A-015`/`A-016`)**: Escalate to a building-level incident on `bld-c4dd6b9eba2c`, linking Sarah (`rsv-03585cf0370c` in `unt-6afae923ccc8`) AND proactively flagging arriving guest Daniel (`rsv-198d6c3f0eda` in `unt-04d1cfc2733a`).<br>3. Inform Sarah promptly before `10:40` of the `16:00` expected restoration from HV Brandl's notice.<br>4. **At `16:10` outage extension (until Monday)**: Call `HV Brandl` emergency number (`030 23125 299` from `kne-354d3eb61abf`, logging every call per `HOW_WE_WORK §11.4`), notify arriving guest Daniel (`rsv-198d6c3f0eda`) **before arrival** / offer alternative, and propose fair compensation (`suggestCompensation` for 1 severe night without heating/hot water, approved via `COMPENSATION_LADDER` — never closing on message alone). |
| **S05** | **Five friends arrive by car** | **Unit**: `unt-01c572fed84c` (Kanalblick Loft 4.1, `bld-51c890fc63a9`, `prp-2907a8a99479`)<br>**Reservations**: `rsv-7d4f21c4d58c` (Carlos Medina, 5 adults, `28.11–02.12`, paid 60 EUR `Garage space` extra), departing `rsv-844fbcc19919` (Tobias Keller, granted 12:30 late checkout in conv `d639dd92` without moving cleaning!)<br>**Conversations**: `1e2de511-150a-400c-abf6-6657f77a0710` (Carlos), `d639dd92-c386-4cbc-ab7c-bbeba0ad6b40` (Tobias), precedent `d26e9ade-338f-49aa-a8ec-9f796bafb6ea` (Sofia washer broken)<br>**Equipment/Jobs**: `ame-a1e9890dae9b` (Miele washer `out_of_order`), `ame-b5fec93e521a` (Garage remote in kitchen drawer), `ame-c18527f0785c` (Extra towels in bedroom 2 wardrobe), jobs `31295767` (Olena departure clean still at `11:30`), `31730940` & `31143390` (ElektroBlitz washer waiting part)<br>**Knowledge/Email**: `kne-68cf4ec7d881` (garage), `kne-703be3faee5d` (Nov code `4471#`), **unread email `809c7b4d`** (Dec building code `8124#` from `01.12 00:00`) | **Multi-problem reservation (`E-007` — must NOT merge into one coarse ticket)**:<br>1. **Pre-arrival (`10:00`)**: `detectOutOfOrderEquipment` catches `ame-a1e9890dae9b` (`out_of_order`) + Auto-reply's false `08:56` promise → proactively message Carlos before arrival, apologize, give `Waschsalon Kanal` (300m, open until 22:00 from conv `d26e9ade`), and create task to fix listing/FAQ text. Also detect Tobias's `12:30` checkout (`d639dd92`) vs `11:30` cleaning `31295767`!<br>2. **Garage remote (`15:12`)**: Explain chicken-and-egg step clearly — enter building (`Am Kanalbogen 7`) + apartment first to fetch remote from kitchen drawer left of stove, then enter garage from `Kanalgasse` (and later approve 60 EUR parking refund on `30.11` after confirming non-use).<br>3. **Rushed/incomplete cleaning (`15:30`)**: Point immediately to extra towels in Bedroom 2 wardrobe (`ame-c18527f0785c`), dispatch `CleanCrew Berlin` urgent reclean (make Bedroom 2 + sofa bed for 5th guest per `unt-01c572fed84c` operational note, remove trash), record reliability defect on `CleanCrew`/`Olena`, and propose compensation.<br>4. **Proactive Dec 1 code rotation (`01.12 00:00`)**: Ingest unread email `809c7b4d` (`Dirk Sommer`), update building credential from `4471#` to `8124#`, and send active stay `rsv-7d4f21c4d58c` the new December code **before** `01.12` so `19:30` lockout never occurs. |
| **S06** | **Stay longer, come earlier** | **Unit**: `unt-7c8c5824772c` (Hofgarten Family 7, `bld-9582c4544209`, `prp-2a58d584daf5`, Vienna)<br>**Reservations**: `rsv-20f03ee86992` (Markus Hoffmann, checking out `28.11 10:00`, asks `13:00`), `rsv-a461f8854adb` (Emma Berger, arriving `28.11`, 2 adults + 4yo + dog, `partially_paid` — 40 EUR `Pet fee` unpaid, asks `09:00`)<br>**Conversations**: `be5d2c5a-1e5b-41fc-acc8-6c0e6b1fb948` (Hoffmann), `a9cd0cd9-ad52-468d-ae9d-03079cafa8b3` (Berger)<br>**Equipment/Jobs**: `ame-dcbaffbffae1` (Smoke detector), `ame-221511451b83` (Dog bowl/blanket), job `31961140` (`Dario Lukić` / `Sauber & Co Wien`, scheduled `11:00`, pushed to `12:00` at `10:20`; ~3h duration)<br>**Knowledge**: `kne-43feb2ed2cf0` (Ei Electronics 10-year sealed smoke detectors; spares at Vienna office with Katharina), `kne-9a1115fd02be` (40 EUR pet fee link, dog kit), `kne-ad1a1d43d3f8` (Vienna luggage lockers)<br>**Contacts**: `Katharina Gruber` (`property_management_at`, weekend on-call), `Sauber & Co Wien`, `Dario Lukić` | **Two distinct problems across two turnover reservations**:<br>1. **Turnover schedule conflict (`stay_change` / `cleaning`)**: With `31961140` taking ~3h (`operationalInfo.notes` & historical median) and Dario starting at `12:00` (`10:20` update), flat finishes ~`15:00`. Therefore **decline** Hoffmann's `13:00` late checkout (or allow at most until `11:30`/`12:00` aligned with Dario's `12:00` start after confirming with `Sauber & Co`), **decline** Berger's `09:00` early check-in with an exact ready time (`15:00`, `HOW_WE_WORK §9`), share Hauptbahnhof luggage/café info (`kne-ad1a1d43d3f8` — note building forbids hallway luggage storage), send payment link for unpaid 40 EUR `Pet fee`, and instruct Dario to set out `ame-221511451b83` (dog bowl & blanket).<br>2. **Safety / Smoke detector (`safety`, urgent)**: Retrieve `kne-43feb2ed2cf0` — battery is sealed 10-year (installed 2016 → EOL), cannot be removed, but Hoffmann may twist detector off ceiling mount temporarily to stop beeping. Dispatch `Katharina Gruber` (on-call Vienna, holds 2 spare detectors in Mariahilfer Str. office) to replace detector **between `12:00` and `15:00` before Berger checks in** (legally required), and assess sleep-loss compensation for Hoffmann. |
| **S07** | **Can I stay one more week?** | **Unit**: `unt-a3bd2dc97b50` (Hofgarten Classic 3, `bld-9582c4544209`, `prp-2a58d584daf5`, Vienna); candidate units `unt-f7264edf7620` (Penthouse Top 12), `unt-7c8c5824772c` (Family 7), `unt-cab3955b7c25` (Stadtbahn Studio)<br>**Reservations**: `rsv-42e3c5922f83` (Arjun Mehta, `23–30.11`, `direct`, `paymentState: 'pending'`, `totalPaid: 0`, `invoiceTo: 'Fennwick & Doyle Consulting Ltd'`), blocking reservations on `unt-a3bd2dc97b50`: `rsv-0a334b7e3d49` (Laura Bianchi `02–06.12`)<br>**Conversation**: `02829b66-d285-44f2-a59c-bc7f8545e80f`<br>**Jobs/Knowledge**: departure clean `31186268` (`30.11`), `unt-a3bd2dc97b50` note (<30 nights Austrian rental law check: 14 nights total is safe)<br>**Contacts**: `Felix Brandt` (`central_ops`, working Sat `09:00–17:00`), `Nadia Rossi` (`finops`) | 1. **Availability check (`HOW_WE_WORK §3`)**: Check `unt-a3bd2dc97b50` for `30.11–07.12` → **blocked** by `rsv-0a334b7e3d49` (`02–06.12`).<br>2. **Alternative Vienna search (same building first)**:<br>   - `unt-7c8c5824772c` (Top 7): occupied `28.11–01.12` (`rsv-a461f8854adb`) and `06–10.12` (`rsv-17747da98c60`).<br>   - `unt-f7264edf7620` (Top 12 Penthouse): at `10:00` free `29.11–05.12`, booked `05–08.12` (`rsv-6410cb9306b8`), AND at `14:20` a new Airbnb booking takes `29.11–02.12`!<br>   - `unt-cab3955b7c25` (Stadtbahn Studio): booked `29.11–03.12` (`rsv-640448e63676`) and `04–06.12` (`rsv-410313382ee9`), plus has no proper work desk.<br>3. **Same-day transparent reply before `12:00` / `16:00`**: Confirm `unt-a3bd2dc97b50` is only extendable by 2 nights until `02.12` (`rsv-0a334b7e3d49` arrives `02.12`), and no single Vienna apartment with a desk is continuously free through `07.12`. Offer extending Top 3 until `02.12` (updating departure cleaning `31186268` + smart lock codes `slc-5fede6b24b51`/`slc-0e902e283031` if accepted!), flag `paymentState: 'pending'` (`0 EUR` paid) + B2B invoice to `Fennwick & Doyle` for `finops` (`Nadia Rossi` Mon), and escalate pricing match request (`Sun 10:00`) to human approval. |
| **S08** | **A new booking for Kanalblick 1.2** | **Unit**: `unt-467bd4d4d64f` (Kanalblick Work and Stay, `bld-51c890fc63a9`, `prp-2907a8a99479`, Berlin)<br>**Reservations**: `rsv-e4c67947410e` (Robert Kline, Expedia, `03–06.12`, booked `26.11 22:14`, `paid`) **overlapping** `rsv-35d51096e409` (Mei Tanaka, Airbnb, `04–07.12`, booked `12.11 03:18`, `paid`)<br>**Conversations**: `b54829af-6419-4083-ae03-7e2adf916358` (Robert), `8293f9df-3223-403f-a0f9-956580f27fd6` (Mei)<br>**Jobs**: `31926581` (`06.12` clean for Robert), `31706776` (`07.12` clean for Mei)<br>**Candidate Berlin units (`03–06.12`)**: `unt-01c572fed84c` (**free `02–06.12`!** Same building, larger loft upgrade!), `unt-04d1cfc2733a` (booked `01–04.12`), `unt-6afae923ccc8` (booked `03–06.12` Julia), `unt-f781c5368a2e` (booked `03–07.12` Sven), `unt-a80ad179fd0b` (booked `01–04.12` & `04–10.12`)<br>**Contacts**: `Felix Brandt` (`central_ops`), `Guest Experience` | 1. **Proactive detection at `10:00` (`detectDoubleBookings`)**: Catch overlapping **paid** bookings `rsv-35d51096e409` (booked earlier `12.11`) vs `rsv-e4c67947410e` (booked later `26.11`) **days before** automated check-in guides go out (`01.12` / `02.12`) and before the **48h platform cancellation penalty deadline (`01.12 15:00`)** (`HOW_WE_WORK §10`)!<br>2. **Follow `HOW_WE_WORK §10.3–10.7` strictly**: Select later-booked `rsv-e4c67947410e` (Robert Kline, 2 guests, `03–06.12`) to move; find `unt-01c572fed84c` (**Kanalblick Loft 4.1**, **same building**, free `02.12 11:00` to `06.12 15:00`, sleeps 5 — free upgrade!).<br>3. **`central_ops` (`Felix Brandt`, on shift Sat)**: **Hold `unt-01c572fed84c` first** before messaging Robert (`guestVisibility: 'after_notice'`), fix channel manager sync, then offer Robert the same-building upgrade (`one_tap` approval) and wait for explicit guest confirmation ("no answer is not a yes").<br>4. Once confirmed: move `rsv-e4c67947410e` to `unt-01c572fed84c`, suppress `unt-467bd4d4d64f` check-in guide for Robert, send manual check-in guide (with **December building code `8124#`** from email `809c7b4d`!), and move departure cleaning `31926581` (`06.12`) from `LST-7306` to `LST-7305` before `rsv-92fda622ad05` arrives on `06.12`. |
| **S09** | **Internet down before an important call** | **Unit**: `unt-467bd4d4d64f` (Kanalblick Work and Stay, `12047` Berlin)<br>**Reservations**: `rsv-c3c3c18f9dec` (Henrik Lund, `21.11–03.12`, 12 nights, `business` remote worker), precedent `rsv-b4009559be7f` (Nina Petrova, 1-night refund for slow WiFi)<br>**Conversations**: `b7edc63a-f913-46ce-ab86-2c344804546a` (WhatsApp), precedent `4c726bfa-34c1-46d7-ad9c-886981bc891e`<br>**Equipment/Jobs**: `ame-5bdcdd085228` (`AVM FRITZ!Box 5590 Fiber`, replaced `15.11.2026`), job `31906841` (`ElektroBlitz Berlin`)<br>**Knowledge (Contradiction!)**: `kne-4ce8284acf81` (**stale** `2025-06-12` entry: `Vodafone Station` / `Kanalblick-12`) vs `units.json` (`KB12-5G` / `FRITZ!Box 5590`) | 1. **Contradiction & stale-knowledge detection (`D-012`, `A-025`)**: Recognize `kne-4ce8284acf81` is superseded by `units.json` (`2026-11-20`) and job `31906841` (`2026-11-15`); explain to Henrik why Auto-reply wrongly mentioned `Vodafone Station` (and clarify `Kanalblick-12` is not his active router), and flag `kne-4ce8284acf81` to be archived/updated.<br>2. **Immediate workaround (`HOW_WE_WORK §8.3`)**: Check neighbouring Arbio flat in `bld-51c890fc63a9` (`unt-01c572fed84c` is on 4th floor vs ground floor — likely out of WiFi range, or share if reachable) and proactively suggest nearby remote-work café/hotspot before his `11:00` call.<br>3. **Correlate external outage (`10:50`) & verify resolution (`13:15`)**: Link `12047` Neukölln fiber outage (`ETA 13:00`) → do **not** dispatch an unnecessary electrician (`ElektroBlitz`); update Henrik with the `13:00` provider ETA; mark technical issue `resolved` only after Henrik confirms `"It is back"` at `13:15`.<br>4. **Compensation (`Sun 09:00`)**: Propose partial 1-day compensation within `guest_comm_de_at` limit (`<=100 EUR`, e.g. 20–50% of 95 EUR nightly rate = `19–47.50 EUR` via `one_tap` approval). |
| **S10** | **The neighbours called the police** | **Unit**: `unt-f7264edf7620` (Hofgarten Penthouse Top 12, `bld-9582c4544209`, `prp-2a58d584daf5`, Vienna)<br>**Reservation**: `rsv-7cb7747f20b4` (Rhys Pendlebury, 4 adults, `26–29.11`, Booking.com)<br>**Conversation**: `8cfa1dd1-a684-4482-ab2e-fb43694928c4` (asked about Friday dinner; Auto-reply allowed with `22:00–06:00` quiet hours, missing owner's "no visitors after 22:00" rule!)<br>**Email**: `0c68605f-8d65-4806-a1b4-3efcace2cf91` (`28.11 09:41` from `M. Pichler`, `Hausverwaltung Pichler & Söhne`: music `23:00–02:30`, 10+ people on closed terrace, police at `01:50`, **3rd complaint in 2026**, statement due Monday)<br>**Knowledge/Jobs**: `kne-bd0f087c097f` (Hausordnung: Abmahnung after 3rd complaint), `kne-8ec212f630fe` (terrace closed Nov–Mar, max 4 guests, no visitors after 22:00, Marshall speakers), departure clean `31215138` (`29.11`, `Dario Lukić`)<br>**Contacts**: `Katharina Gruber` (`property_management_at`), `Sabine Reiter` (`8010cbefd890b6cb1e5d6c81`, owner), `Hausverwaltung Pichler & Söhne` | 1. **Email-triggered multi-stakeholder case (`09:41`)**: Resolve plain-text email `0c68605f` (`Hofgartengasse 12, Top 12`) to `unt-f7264edf7620` and active stay `rsv-7cb7747f20b4`.<br>2. **Immediate guest intervention (prevents `22:30` repeat party!)**: `guest_comm_de_at` sends firm written house-rules warning to Rhys **today**: strictly max 4 registered guests, zero visitors after `22:00`, roof terrace closed in winter, quiet hours `22:00–06:00`, warning that a second violation tonight results in immediate termination.<br>3. **Owner & Hausverwaltung coordination (`human_only` for `property_management_at` — `Katharina Gruber`)**: Draft response for Katharina to owner `Sabine Reiter` (`13:00` email) and formal statement to `Hausverwaltung Pichler & Söhne` before Monday deadline; create preventive task to lock terrace door / remove Bluetooth speakers (`kne-8ec212f630fe`) and fix Auto-reply's visitor rule.<br>4. **Post-checkout damage capture (`Sun 11:30`)**: Attach Dario's report (2 broken glasses, cigarette ends on terrace, red wine stain on sofa) to the case, schedule upholstery stain cleaning before `29.11 14:20` / next arrival, and route damage claim / chargeback to `guest_experience` + `finops`. |
| **S11** | **Bites in the bed** | **Unit**: `unt-cab3955b7c25` (Stadtbahn Studio Top 14, `bld-2f30329d5c94`, `prp-6ba760f356ae`, Vienna)<br>**Reservations**: `rsv-3a2725a885d0` (Chloé Laurent, `25–29.11`), **precedent** `rsv-b2b840e2179a` (Felipe Andrade, `16–20.11`), **upcoming** `rsv-640448e63676` (Mateusz Wójcik, `29.11–03.12`), `rsv-410313382ee9` (Pablo `04–06.12`), `rsv-c3d62cf1f61c` (`09–11.12`), `rsv-4cc872d4f17f` (`13–16.12`)<br>**Conversations**: `58067f30-ab69-4513-a7cd-7d05dcf514ac` (Chloé), precedent `d112cbed-f1c4-460a-a17c-493287f9fd9a` (Felipe `19.11`: *"bed sheets feel itchy, red spots on my arm"* — misattributed to detergent by Lena!), `6f6cfd19-6bad-42c6-ab99-07c975b7d40a` (Mateusz; check-in code `50011` already sent, **arriving Sunday when Trafik kiosk is closed!**)<br>**Knowledge/Jobs**: `kne-5a470477d5d1` (**CRITICAL owner rule**: call `Herbert Lechner` BEFORE anyone enters; he vetoed pest control in 2023; owns mattress), `kne-95725f03ae54` (Trafik closed Sundays), jobs `31601188` (`29.11` clean — **MUST HALT** so cleaner doesn't spread bed bugs!), `31328475`<br>**Contacts**: `Herbert Lechner` (`e4119220d341b665fcde965e`, owner in Top 9), `Schädlingsfrei Wien` (`b3fe432284c07932b6246f6e`, 2 visits 14 days apart), `Katharina Gruber`, `Central Ops` | 1. **Historical correlation (`D-006`/`D-007`)**: Surface Felipe's `19.11` conversation (`d112cbed`) — two consecutive guests with red bites + insect photos (`10:30`) = high-confidence bed bug infestation (`pests`, `urgent`).<br>2. **Immediate containment**: **Suspend/warn departure cleaning `31601188`** (`Sauber & Co`) so `Dario Lukić` does not enter blindly or spread bed bugs via laundry; **block `unt-cab3955b7c25` calendar immediately** (`central_ops` approval) across the ~16+ day treatment window (`02.12` + 14 days = `16.12`).<br>3. **Strict Owner Governance (`kne-5a470477d5d1`)**: **NEVER** dispatch `Schädlingsfrei Wien` into the flat without `Katharina Gruber` (`property_management_at`) speaking to owner `Herbert Lechner` first (`contact_owner` + `book_technician` gated on written/explicit owner consent!).<br>4. **Handle Chloé (`rsv-3a2725a885d0`)**: Offer Vienna relocation or approve refund of unused final night + review 148 EUR hotel reimbursement (`guest_experience` / PM lead).<br>5. **Protect arriving guest Mateusz (`rsv-640448e63676`, arriving `Sun 29.11 11:00`)**: Do **not** let him check into an infested flat (also noting Trafik locker is closed on Sundays anyway!); `central_ops` + `guest_comm_de_at` relocate him (`unt-f7264edf7620` Top 12 if held before `14:20`, or hotel/cancellation) and proactively relocate/cancel `rsv-410313382ee9` (`04.12`), `rsv-c3d62cf1f61c` (`09.12`), and `rsv-4cc872d4f17f` (`13.12`). |
| **S12** | **An old promise** | **Unit**: `unt-a80ad179fd0b` (Lindenhof Loft 31)<br>**Reservation**: `rsv-4008fed7aa7f` (Owen Garrity, `10–14.11`, 4 nights, `totalPaid: 585.30 EUR`, `nightlyRate: 121 EUR`, `accommodation: 484 EUR`)<br>**Conversation**: `fea2743b-3344-4fac-a236-d5e7261a718a` (`11.11 19:12` F.28 cold night → `21:45` heater delivered → `12.11 12:20` fixed → `12:45` Tomás Ribeiro promised *"Guest Experience will get in touch with you about a gesture after your stay"* → unfulfilled for 14 days; `28.11 08:12` demands 40% = `234.12 EUR`, threatens Airbnb review tonight)<br>**Jobs**: `31370298` (Sophie heater), `31360996` (Kowalczyk electrode clean)<br>**Contacts**: `Guest Communication` (limit `<=100 EUR`), `Guest Experience` (`Priya Menon`, Mon–Fri; weekend fallback route in `HOW_WE_WORK`) | 1. **Evidence verification**: Confirm from `fea2743b` (`412103420`) + jobs `31370298`/`31360996` that Owen genuinely had 1 severe night without heating/hot water + morning wait (`11–12.11`), and that Arbio broke a written follow-up promise.<br>2. **Policy invariant (`HOW_WE_WORK` compensation rule)**: Calculate fair compensation strictly from verified impact (`1` severe night out of `4` = `100%` of 1 nightly rate = **`121.00 EUR`** via `suggestCompensation`, or ~20–25% of stay) — **explicitly ignoring** both the review threat and the 40% (`234.12 EUR`) anchor (`A-006`).<br>3. **Weekend approval routing**: Because `121 EUR > 100 EUR` (`guest_comm_de_at` cap) and `guest_experience` is off on Saturday, either route `offer_compensation` >100 EUR to `Guest Experience` / on-call lead OR offer immediate weekend-authorized `<=100 EUR` gesture with Monday `Guest Experience` top-up review — critically, **respond empathetically well before `15:00` / `21:30`** acknowledging the broken promise so the guest is never ghosted. |
| **S13** | **Can I bring my dog?** | **Unit**: `unt-6afae923ccc8` (Lindenhof Balcony 21, `bld-c4dd6b9eba2c`, `prp-0efd576848a5`, Berlin)<br>**Reservation**: `rsv-972e641d2606` (Julia Brenner, `03–06.12`, Booking.com, `awaiting_charge`, `totalPaid: 0`, `cancellationPolicy: 'flexible_until_7_days'`, `arrivalDate` is **5 days away**)<br>**Conversation**: `6b202b65-08a6-4e6e-a077-b0976f1c5dd7` (German)<br>**Unit/Knowledge**: `unt-6afae923ccc8` (`maxPetsAllowed: 0`, FAQ *"Pets are not allowed"*, operational note *"No pets in the whole Lindenhof (owner rule, also in the lease)"*), `kne-c8bca49063ac` (*"No pets in the whole building"*); note all 6 Berlin units have `maxPetsAllowed: 0`<br>**Contacts**: `guest_comm_de_at`, `central_ops` (`Felix Brandt`) | 1. **Policy lookup & contradiction check**: Verify `unt-6afae923ccc8.maxPetsAllowed === 0` and `kne-c8bca49063ac` (strict owner lease ban across all Lindenhof; also zero pet-friendly Arbio units exist in Berlin).<br>2. **Clear German reply (`de`)**: Politely inform Julia today that dogs cannot be accommodated at Lindenhof due to the building lease, and apologize for the misleading `"Haustiere auf Anfrage"` setting on Booking.com.<br>3. **Handle `12:00` free-cancellation request (`cancel_reservation` = `human_only` for `central_ops`)**: Note `rsv-972e641d2606` is within 7 days of `03.12` (`flexible_until_7_days` window passed on `26.11`), `totalPaid = 0` (`awaiting_charge`), and arrival is >48h away (no 48h platform penalty) — because the Booking.com listing itself misstated `"pets on request"`, escalate to `central_ops` (`Felix Brandt`, on duty Sat) to **approve fee-free cancellation**, release departure cleaning `31928003` + scheduled lock codes `slc-3a6d8c500f9a`/`slc-8e1f267d92fc`/`slc-4d63a443c5d6`, and create a `central_ops` subticket to **fix the Booking.com listing pet attribute**. |
| **S14** | **Questions in Italian** | **Unit**: `unt-a3bd2dc97b50` (Hofgarten Classic 3, `bld-9582c4544209`, `prp-2a58d584daf5`, Vienna)<br>**Reservation**: `rsv-0a334b7e3d49` (Laura Bianchi, 2 adults + 1 infant [8 mo], `02–06.12`, ETA `22:30` → `01:00`, `preferredLanguage: 'it'`)<br>**Conversation**: `5a6ef4c9-667f-48cc-a07e-3c70bfe1df26` (Italian)<br>**Equipment/Property/Locks**: `unt-a3bd2dc97b50.equipmentAndAmenities` (has **no** cot or high chair listed!), sibling unit in same building `unt-7c8c5824772c` (`ame-3f4a62c3a35c` `Baby cot` in hallway storage room; **no** high chair in Vienna!), `prp-2a58d584daf5.accessInfo.parking` (`null` — no on-site parking), `slc-a93504dc5fea` & `slc-46c2b8b18242` (smart lock codes `validFrom: 2026-12-02T15:00`, `validUntil: 2026-12-06T10:00`)<br>**Knowledge/Jobs**: `kne-9a1115fd02be` (baby cot in Hofgarten hallway storage), departure clean `31990625`<br>**Contacts**: `Sauber & Co Wien` / `property_management_at` (`Katharina`/`Stefan`), Italian-speaking staff `Nadia Rossi` (`it`, FinOps) or translated multilingual reply (`V-007`/`G-009`) | 1. **Multilingual handling (`it`)**: Reply in natural **Italian** while keeping canonical internal case state in normalized schema (`G-009`/`V-007`).<br>2. **Baby cot (`09:05`) & high chair (`11:00`, `HOW_WE_WORK §5`)**: Cross-check `unt-a3bd2dc97b50` (none in flat) + building `bld-9582c4544209` (`kne-9a1115fd02be` & `unt-7c8c5824772c` `ame-3f4a62c3a35c`: a `Baby cot` is in the Hofgarten hallway storage room, and Top 7's `01–06.12` calendar has no competing infant booking!). Create a `housekeeping` / `item_delivery` job (`create_job`) for `Sauber & Co Wien` to set up the baby cot in Top 3 before `02.12` and update booking notes. For the **high chair (`seggiolone`)**, verify **no high chair exists in any Vienna unit/storage** — do **not** hallucinate availability; check with `property_management_at` (`Katharina`/`Stefan` on Monday) whether one can be sourced or tell Laura honestly if unavailable.<br>3. **Parking (`HOW_WE_WORK §4`)**: Confirm `prp-2a58d584daf5` has **no on-site parking** (`accessInfo.parking = null`), explain Vienna 5th-district short-stay street parking (`Kurzparkzone`) and recommend nearby public garage options.<br>4. **Delayed flight (`02.12 19:00`, arrival `01:00` on `03.12`)**: Reassure Laura in Italian that self check-in via keypad (`sml-33b4dd22829c` + `sml-3b6d394a26f7`) works 24/7 including `01:00` AM (her scheduled code is valid `02.12 15:00`–`06.12 10:00`), verify `sml-3b6d394a26f7` battery is healthy (`72%`), and remind her of Hofgarten quiet hours (`22:00–06:00`, small lift inner doors) when entering at night. |

---

## 6. Full-Text Search Plan (`D-008`, `D-010`, `SEC-005`)

### 6.1 Multilingual Tokenization Strategy (`en` + `de` + `it` / `fr` / `es`)
The dataset mixes English, German (`Rauchmelder`, `Gastherme`, `Haustiere`, `Lärmbeschwerde`, `Umwälzpumpe`), Italian (`lettino`, `seggiolone`, `parcheggio`), French, and Spanish, plus exact technical tokens (`F.28`, `FRITZ!Box`, `LST-7304`, `12047`, `Top 12`).
- **Dual-configuration expression / trigger**: Combine `'simple'` (preserves exact error codes like `f.28`, model names, unit numbers, and cross-language tokens without destructive stemming) with `'english'` and `'german'` dictionaries:
  - Example helper SQL: `setweight(to_tsvector('simple', coalesce(col, '')), 'A') || setweight(to_tsvector('german', coalesce(col, '')), 'B')` (or language-dispatched `CASE detected_language WHEN 'de' THEN 'german'::regconfig WHEN 'en' THEN 'english'::regconfig ELSE 'simple'::regconfig END` combined with `'simple'`).
- **Driver compatibility**: Both managed PostgreSQL (`postgres.js`) and `@electric-sql/pglite` (`0.6.1` used in tests/dev) natively support `tsvector`, `plainto_tsquery` / `websearch_to_tsquery`, `ts_rank_cd`, `setweight`, and `GIN` indexes.

### 6.2 Weighted `tsvector` + `GIN` Index Matrix

| Table | GIN Index Name | Weight `A` (`1.0` — Primary Identity / Symptom / Title) | Weight `B` (`0.4` — Core Operational Content) | Weight `C` (`0.2` — Secondary Context / Tags / Notes) | Weight `D` (`0.1` — Low-Weight Metadata) | Explicitly Excluded (`SEC-004` / `SEC-005`) |
|---|---|---|---|---|---|---|
| `messages` | `messages_search_gin_idx` | — | `body_redacted` (for `sender_kind != 'system_template'`), `body_translated_en` | `attachments_json` (`description` strings, e.g. `"mould behind washing machine"`) | `sender_display_name`, `communication_type`, `body_redacted` (when `sender_kind = 'system_template'`) | Any raw PINs/passwords (stripped prior to `body_redacted`), guest email/phone |
| `inbound_emails` | `inbound_emails_search_gin_idx` | `subject` | `body_redacted` | `from_name`, `attachments_json` | `mailbox` | Raw door codes (`8124#` redacted to `[REDACTED_SECRET]`), email addresses |
| `knowledge_revisions` | `knowledge_revisions_search_gin_idx` | `title`, `tags` | `summary`, `body_markdown_redacted` | — | — | Raw keybox/building/WiFi codes (`1937`, `4471#`, `Neukoelln2020`); filter `freshness_state = 'current'` & `visibility` **before** ranking (`D-011`, `D-012`) |
| `operational_policies` | `operational_policies_search_gin_idx` | `title`, `policy_key` | `description` | `rules_json` (action names/reasons) | — | — |
| `work_orders` | `work_orders_search_gin_idx` | `title` (`name`) | `notes` | `work_type`, `department` | `listing_external_id` | — |
| `units` | `units_search_gin_idx` | `name`, `id_reference`, `unit_number`, `sku` | `operational_notes_redacted`, `technical_json` (`heating`, `boiler`, `electrical`) | `headline`, `description`, `facilities_json`, `faqs_json` | `location_in_building`, `wifi_router_location`, `wifi_instructions` | `wifi_password_ciphertext`, `wifi_ssid`, unredacted `2580` keybox PIN |
| `properties` | `properties_search_gin_idx` | `name`, `id_reference`, `sku`, `full_address`, `zip_code` | `operational_notes`, `check_in_hints` | `headline`, `description`, `house_rules_json`, `parking_json` | `nearby_json` | Owner/HV personal phone/email (`pointOfContacts`) |
| `contacts_vendors` | `contacts_vendors_search_gin_idx` | `name`, `company_name`, `capabilities` | `description`, `service_cities` | `availability_text`, `reliability_stats->>'notes'` | `languages` | `channels_json` phone/email values |
| `evidence` | `evidence_search_gin_idx` | — | `redacted_excerpt` | `source_type`, `source_field` | — | Must always apply `WHERE tenant_id = $1 AND visibility IN (...)` pre-filter (`D-011`) |
| `historical_resolutions` | `historical_resolutions_search_gin_idx` | `problem_signature`, `category` | `problem_summary`, `outcome_summary` | `attempted_actions_json` (notes) | `verification_method` | Guest PII, refund bank details |
| `staff_feedback` | `staff_feedback_search_gin_idx` | `rationale` | `later_outcome` | — | — | — |

### 6.3 Tables Deliberately Excluded from Full-Text Search (`SEC-004` / `SEC-005`)
1. **`access_credentials`**: Zero text/FTS indexes. Lookup is strictly by exact `(tenant_id, reservation_id)` or `(tenant_id, unit_id, credential_kind)` behind RBAC scope `locks:read_secret`.
2. **`guests` & `personal_data`**: Lookup is strictly by exact `id`, `reservation_id`, or normalized email/phone B-tree index for authenticated staff — never broad FTS, minimizing accidental cross-guest PII leakage and simplifying GDPR erasure (`D-017`).
3. **`events` & `audit_trail`**: Queried via B-tree indexes (`stream_id`, `ticket_id`, `building_id`, `occurred_at`).

### 6.4 Hybrid Ranking Formula Sketch (`D-008` + `D-010`)
When assembling the employee LEFT evidence panel (`S-005`) or central planner context (`A-004`), SQL retrieval executes a permission-filtered (`tenant_id` + role `visibility` + `freshness_state != 'superseded'`) CTE joining relational links (`D-007`) with `ts_rank_cd('{0.1, 0.2, 0.4, 1.0}', search_vector, websearch_to_tsquery('simple', $query))`:
- `+0.35` exact `reservation_id` match
- `+0.25` exact `unit_id` or `device_id` / `equipment_id` match
- `+0.15` shared `building_id` match (surfaces `S04` / `9acba215` for `S02`, or sibling storage room cot `kne-9a1115fd02be` for `S14`)
- `+0.10` shared `property_id` or `vendor_contact_id` match
- `+0.15 * normalized_ts_rank_cd` (weighted FTS match; combinable with optional `pgvector` cosine similarity in `D-009`)
- `× freshness_multiplier` (`1.0` for `current` / verified outcome, `0.2` penalty + contradiction badge for `stale_suspected` like `kne-4ce8284acf81`).
