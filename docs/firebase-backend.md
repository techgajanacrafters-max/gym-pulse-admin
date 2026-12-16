# GymPulse Firebase backend

SQLite is the offline-first working copy. Firestore holds shared gym records and compact subscription transaction metadata. Authentication identifies gym owners, staff, and platform administrators. Gym records are scoped beneath the gym and its owner profile; user sign-in mappings store only the gym, display name, role and join time.

## Firestore layout

| Path | Contents |
| --- | --- |
| `gyms/{gymId}` | Gym identity, owner name, seven-day trial dates, and compact subscription summary |
| `gyms/{gymId}/gym_owners/{ownerUid}` | Canonical owner profile and owner-scoped collections |
| `gyms/{gymId}/gym_owners/{ownerUid}/{collection}/{documentId}` | Members, attendance, payments, reports, staff, plans and settings |
| `gyms/{gymId}/gym_owners/{ownerUid}/subscriptions/current` | Current paid Growth entitlement, updated by admin review |
| `users/{uid}/gyms/{gymId}` | Minimal account-to-gym lookup for sign-in |
| `subscription_payment_submissions/{id}` | UPI transaction metadata and review state; no screenshot fields |

Activity history is synced to the gym owner's canonical collections while the device keeps a 30-day local cache. Dashboard/report screens calculate from canonical records; the app does not maintain copied report summaries. A one-time owner-authorized cleanup removes duplicate projections and legacy member photo fields while preserving canonical business records and payment references.

## Authorization

The Firestore rules require a current tenant membership for gym reads. Owners can manage their gym records, staff can read operational records and write attendance, and platform administrators can review payment submissions and update subscription entitlements. Users cannot self-assign platform-admin status. Cloud Storage uploads are disabled. See `firebase/firestore.rules` and `firebase/storage.rules`.

## Deployment

The Firebase project configured in the app is `gympulse-cloud-2026-11`. Enable Email/Password authentication and Firestore. Cloud Functions require the Blaze plan; deploy them only after billing is enabled. Firestore rules and Firebase Hosting can be updated independently on Spark:

```powershell
firebase use gympulse-cloud-2026-11
firebase deploy --only firestore:rules,hosting
```

The QR check-in page calls `memberWebAttendance`. It requires the Cloud Function to be deployed, which is unavailable on Spark. The GymPulse Flutter web app is deployed independently through Vercel. Firebase Storage is not initialized and uploads stay disabled.

Create and verify the configured primary administrator's Email/Password Auth account. The admin console has no account creation or first-login setup flow; it checks only the verified configured email. `platform_admins` documents do not grant access. The admin console lives under `admin-web/public`; the manual UPI review flow is documented in `docs/cloud-setup.md`.

## First-device migration

The cross-project legacy migration copied 12 owner-scoped gym workspaces from `tg-fitness-7bb0c` into `gympulse-cloud-2026-11`; the source project remains intact as a backup. Rows without a verifiable gym association were left in the source. Some imported legacy accounts need password resets because their Firebase password salts were not available for a safe hash transfer. Staff accounts are provisioned through Firebase Authentication and owner-scoped Firestore rules. On another device, sign in with the owner/staff email and password to choose the associated gym and download its records.
