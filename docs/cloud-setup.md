# GymPulse cloud setup

GymPulse uses SQLite as its offline working copy and syncs shared records to gym-owner-scoped Firestore collections. Subscription payments are collected manually by UPI; the app displays the supplied monthly/yearly QR and submits only the UPI reference for administrator review. Payment screenshots are not collected.

## Firebase project setup

1. Enable Firebase Authentication **Email/Password**. Keep Anonymous sign-in enabled only for existing local-first owner flows that need it.
2. Enable Firestore.
3. Deploy Firestore rules from the project root. The Firestore rules can be deployed on Spark without Cloud Functions:

   ```powershell
   firebase use gympulse-cloud-2026-11
   firebase deploy --only firestore:rules
   ```

Staff provisioning uses Firebase Authentication and owner-scoped Firestore rules. The QR check-in endpoint, scheduled web reminders, and cloud data compaction require Cloud Functions, which need Blaze. The admin console is on Firebase Hosting; the Flutter web app is deployed through Vercel. The canonical app data path is `gyms/{gymId}/gym_owners/{ownerUid}/{collection}/{documentId}`. Subscription submissions contain only compact payment metadata.

## Set up the platform administrator

1. Create the primary administrator account in **Firebase Console → Authentication → Users** using Email/Password and verify its email.
2. The verified primary email is allowlisted in `admin-web/public/app.js` and `firebase/firestore.rules`. The login page has no account creation or first-login setup flow and does not create Firestore admin records.
3. The admin site and Firestore rules are restricted to the configured primary email; `platform_admins` documents do not grant access.
4. Deploy the admin console to Firebase Hosting:

   ```powershell
   firebase deploy --only hosting
   ```

   The site uses the Firebase web app config in `admin-web/public/app.js`. Add the Hosting domain to **Authentication → Settings → Authorized domains** if Firebase sign-in requests it.

## Payment review flow

1. The gym owner selects monthly ₹499 or yearly ₹4,990 in **Settings → Subscription packages**.
2. The app shows the corresponding fixed-amount UPI QR. After paying, the owner enters the UPI transaction/UTR ID. Screenshots are not collected.
3. The app writes one `subscription_payment_submissions/{submissionId}` metadata document with the reference, amount and gym context in `pending` status.
4. A platform admin signs into the Hosting console, checks the gym, amount and UPI reference against the payment account, then approves or rejects the submission. Rejection requires a reason.
5. Approval activates the Growth entitlement for the selected period in `gyms/{gymId}/gym_owners/{ownerUid}/subscriptions/current`; the signed-in app receives the entitlement through its Firestore subscription listener.

The supplied QR codes pay to the UPI destination encoded in the images. This is a manual payment process: the app does not receive an automatic bank confirmation. Admins must verify the UPI payment in their payment account before approval. The admin website is a review queue, not a payment gateway. The first owner sync after deployment runs a one-time cleanup of legacy screenshot objects and duplicate report/staff projections; canonical membership, payment, attendance and member records are retained.

## Data layout and retention

- Keep gym data under `gyms/{gymId}/gym_owners/{ownerUid}` and the minimal sign-in mapping in `users/{uid}/gyms/{gymId}`.
- Keep only the subscription transaction metadata needed for review; do not store screenshots or image paths.
- Recent activity remains in the device SQLite cache for the app's rolling retention window. Cloud collections remain the shared source of truth for synced member and financial history.

## Legacy migration status

The 12 legacy gym workspaces with a verifiable owner were copied from `tg-fitness-7bb0c` to `gympulse-cloud-2026-11`. The old project was left intact as a backup. Root records without a verifiable gym ID were skipped rather than assigned to a gym by guesswork. Some legacy email/password accounts need a password reset because Firebase did not provide the salt needed to transfer their password hashes.
- The app writes compact report summaries instead of copying full payment and attendance tables into multiple report collections.
- Firestore and Storage rules are restrictive by default. Storage uploads are disabled; keep the platform-admin check intact.

## Local admin website preview

With Firebase CLI installed and authenticated, run `firebase emulators:start --only hosting` for a Hosting preview or deploy with the command above. Before launch, verify one pending payment end-to-end, approve and reject cases, cross-gym access denial, and an expired/renewed subscription.
