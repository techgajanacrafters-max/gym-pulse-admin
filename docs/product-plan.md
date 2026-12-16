# GymPulse product plan

## Product

**GymPulse** is a mobile-first operating app for independent gyms. It helps an owner replace paper registers and scattered spreadsheets with one place for members, memberships, dues, attendance, staff access and business snapshots.

### Positioning

> Run your front desk from your phone. Know who is active, who owes, and who has checked in.

Start with owner-operated gyms and fitness studios in India with roughly 50–500 active members. Keep setup simple, make the daily front-desk workflow fast, and sell reliable records and renewal visibility before promising automation that is not live yet.

## Subscription model

GymPulse has one Growth subscription for a gym: ₹499 monthly or ₹4,990 yearly, with a seven-day Growth trial for each new gym. It includes member profiles, plans, payment/dues tracking, QR attendance, receipts, reports, staff access, reminders, cloud sync and exports, up to the current capacity limits.

Owners pay using the app's fixed-amount UPI QR and submit the transaction reference. A GymPulse platform administrator verifies the transfer and approves or rejects it in the hosted review console. Approval activates the selected monthly or yearly period. This is a manual verification workflow, not automatic bank reconciliation or a payment gateway.

The app stores the seven-day trial locally and mirrors trial metadata to the tenant record. The current app does not yet have server-enforced expiry checks on every privileged operation; treat the trial as a product preview until entitlement checks are enforced server-side.

## Current foundation

- Member, plan, fee, attendance, reminder, staff and reporting workflows are implemented in the Flutter app. Member sign-in has been removed.
- Gym records sync to tenant-scoped Firestore collections, with SQLite as the offline working copy.
- The **Settings → Subscription packages** screen offers the Growth plan and UPI payment submission; a platform admin reviews payment evidence.

## Product roadmap

### Phase 0 — Design partners (now)

1. Interview 10 owners across small, medium and multi-location gyms. Ask them to show the member renewal and attendance tasks they repeat daily.
2. Recruit five gyms for a 4–6 week pilot. Onboard one gym at a time and observe their actual front-desk use.
3. Track time to set up, weekly active owners/staff, members entered, fee records entered, attendance scans, renewal follow-through, support requests and reasons for churn.
4. Validate the single plan's ₹499 monthly / ₹4,990 yearly pricing with pilot gyms before a public launch.

### Phase 1 — Sellable single-gym release

1. Finish data export/import and reliable migration from spreadsheets. Keep encrypted backups and restore flows easy to find.
2. Add first-run sample/demo mode, a short guided setup checklist, empty-state help, searchable support/contact details and an in-app version/about screen.
3. Add customer-visible plan/renewal terms and usage meters. Enforce caps only from a trusted entitlement source, never a local-only preference.
4. Verify Android device installation, low-end phone performance, offline operation, backup/restore, role permissions, notification delivery and data deletion.
5. Prepare privacy policy, terms, support process, data retention/deletion process, Play listing assets, release signing and a public product support page.

### Phase 2 — Cloud multi-tenancy and billing

The real multi-tenant release requires a Firebase project and configuration files. Use the following architecture once the project is provisioned:

- Firebase Auth for owner/staff identity; never treat a locally stored tenant ID as authorization.
- Firestore collections scoped under `tenants/{tenantId}/...`, with a trusted membership record mapping each user to permitted tenant IDs and roles.
- Firestore Security Rules that verify authenticated membership and role for every read/write; emulator tests for cross-tenant access denial before launch.
- Cloud Functions for tenant creation, invitations, billing webhooks or Play purchase verification, entitlement changes, audit events and deletion requests.
- An app-side repository abstraction to keep SQLite offline cache and cloud sync behind the same feature API; define conflict handling, tombstones, retry queues and migration before enabling sync.
- Billing records and entitlements controlled server-side. Verify purchase tokens with the relevant platform service; never trust a client-side “paid” flag.
- Tenant export/delete, owner handover, encryption/backups, monitoring, incident response, rate limits and support tooling.

Play-distributed app subscriptions that unlock in-app app features or cloud software generally fall under Google Play Billing unless an eligible exception/program applies. Confirm the current Play policy and the chosen distribution model before adding checkout or payment links. Do not route Play app users to an outside checkout from a button until eligibility and enrollment are confirmed.

### Phase 3 — Growth

- Multi-location owner console, branch-level permissions, consolidated reports and reliable cross-device sync.
- UPI/payment-provider integrations, GST-ready invoices and WhatsApp messaging only after validating provider fees, consent, delivery costs and support burden.
- Web owner dashboard and import tools for gyms that manage large rosters on computers.
- Plan changes, grace periods, dunning, cancellation, refunds and a small support/admin console.

## Product and service model

- Sell a recurring software subscription per gym account/location, not per member transaction.
- Charge separately for one-time migration or on-site setup only when those services are genuinely delivered; publish those fees before work begins.
- Keep gym membership payments inside the gym's own accounting flow. GymPulse's subscription is a separate software bill paid by the gym owner.
- Start with one clear support channel and published response hours. Add enterprise promises (SLA, dedicated manager, custom integrations) only when they can be met.

## Release gates

- At least five pilot gyms can complete daily membership, due and attendance work without developer assistance.
- No cross-gym data exposure in tenant-isolation tests once cloud tenancy exists.
- Backup restore and tenant data export/deletion are exercised on real devices.
- Paid plan limits and cancellation/expiry states are verified on the trusted backend.
- Store listing, privacy disclosures, billing rules, tax invoices and customer support details are ready for the launch country.

## Market references

- [GymFlow India pricing](https://gymflow.in/pricing/india)
- [AdviceFit India pricing](https://advice.fit/)
- [Google Play payments policy](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en)
- [Google Play subscription policy](https://support.google.com/googleplay/android-developer/answer/18265346?hl=en)

