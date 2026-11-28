# Lane B needs (frozen files)

Changes lane B would like in frozen files. None blocks lane B: each one is worked around in
lane B's folders as described.

## 1. `CoreConfig` has no key for a learned default owner (`ConfigChange.default_owner`)

- **What:** `ConfigChangeSchema` (frozen, `src/domain/learning.ts`) has a `default_owner`
  change `{ category, team }`, but `CoreConfig` (`src/config/index.ts`) has nowhere to put it.
- **Why:** a lead can approve "tickets of category X belong to team Y" from repeated owner
  corrections; `applyPolicy` must land it somewhere.
- **Exact change:** add to `CoreConfig`
  `readonly defaultOwnerByCategory: Readonly<Partial<Record<Category, TeamId>>>;` with
  `defaultOwnerByCategory: {}` in `defaultConfig`, and let `applyPolicy` set it.
- **Workaround now:** `applyPolicy` ignores `default_owner` changes; `defaultOwnerFor(category,
  versions)` in `src/agent/learning.ts` (exported in `src/exports/lane-b.ts`) returns the
  approved team for a category (latest version wins). Callers that assign owners read it.

## 2. A guest-view template for a move offer

- **What:** `src/guest-view/templates.ts` (lane A) has no "we have another flat for you"
  template. Proposals use the existing `bookingChange` key ("There is a change to your booking
  that we need to discuss with you.") for the HOW_WE_WORK §10.5 offer.
- **Exact change:** a `moveOffer` template (en + de) with `{when}` and, when the candidate is a
  downgrade, a fixed sentence that says so; then add `moveOffer` to
  `GUEST_MESSAGE_TEMPLATES` in `src/agent/proposal-kit.ts`.

## 3. Pets on the replacement search (`src/relocation/replacement.ts`, lane B, FYI)

`findReplacementUnits` / `chooseTonightOption` (used by lane A's detectors) still ignore pets;
lane B's `findRelocationOptions` (priority) checks `maxPetsAllowed`. Integration may switch
`chooseTonightOption` to `findRelocationOptions` once lane A's tests are merged (S06 Berger has
a dog).
