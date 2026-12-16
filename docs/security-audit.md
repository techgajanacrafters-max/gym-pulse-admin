# GymPulse security review

Review date: 2026-12-02  
Scope: source review of the Flutter app, Firebase rules and functions, and hosted admin/check-in pages. No production account or Firebase console access was used.

## Changes made in this review

- Public QR check-in calls the `memberWebAttendance` server function. It does not read protected gym documents from an unauthenticated browser or save member identifiers in local storage.
- The function validates identifiers and actions, derives attendance time on the server from the supplied timezone offset, returns no-store responses, and uses an explicit Hosting origin allowlist.
- Firebase Hosting now sends content-type, framing, referrer, HSTS, and permissions headers on both sites. The admin site also has a Content Security Policy for its local app and the Firebase/Google services it uses.
- The admin sign-in page no longer pre-fills the administrator address, bounds credential lengths, shows generic authentication errors, and indicates when sign-in is in progress.

## Controls found in source

- Firestore rules scope operational records to gym owners and active staff, restrict administrative writes, and deny unmatched paths. Storage rules deny all client reads and writes.
- Firebase Auth supplies identity. The platform-admin rule requires a verified email matching the configured administrator. Firestore rules enforce this on server-side requests; hiding controls in the browser is not the authorization boundary.
- The Flutter app activates App Check for Android and Apple builds. Web App Check is not initialized in this source.
- The Firestore SDK uses document/query APIs rather than SQL. Local SQLite operations are parameterized; no user-controlled SQL interpolation was found in the reviewed paths.
- Dynamic admin HTML output is escaped before insertion. Check-in feedback is constructed with `textContent`.
- `.env`, `.env.*`, signing keys, and local Android signing properties are ignored by `.gitignore`. The Firebase web API key is public client configuration, not a server secret; it still needs API/referrer restrictions in Google Cloud.
- File upload storage is disabled by the current Firebase Storage rules. CSV import is client-side and bounded, then written through Firestore rules.

## Remaining risks and operator actions

1. **Public check-in abuse:** check-in is intentionally unauthenticated. Its in-memory throttle is per function instance and can be bypassed by scaling, restarts, or distributed requests. Add an edge/service-level rate limit or a verifiable App Check/token flow before relying on this endpoint against deliberate abuse.
2. **Firebase API key restrictions:** restrict the browser key to the exact Hosting domains and only the Firebase APIs required by the app in Google Cloud Console. Do not treat the key as a secret or rotate it as if it were a service-account credential.
3. **Authentication throttling:** the admin console relies on Firebase Authentication for credential checking. Confirm email-enumeration protection and appropriate password/abuse protection are enabled for the project in Firebase Authentication / Identity Platform.
4. **App Check:** initialize a production web provider and enable enforcement for Firestore and callable functions only after the web app is registered and verified. Check-in remains public by design and needs a separate token/rate-limit design.
5. **Tenant schema validation:** rules strongly scope access, but many operational documents accept flexible field shapes. Add field allowlists/type/range checks for each collection as the schema stabilizes; test legacy migration paths before tightening them.
6. **Health data at rest:** SQLite is app-private but not SQLCipher encrypted. Decide whether health notes should be encrypted or excluded, and protect device backups and exported backups.
7. **Secrets/history:** this workspace has no usable Git repository metadata, so commit history could not be scanned. Before the first commit/release, scan the working tree and signing/config files and inspect the generated release package.
8. **Verification:** no dependency advisory scan, Firebase Emulator rules tests, production build, penetration test, or device/package inspection was run for this review.
9. **Firebase deployment prerequisites:** Cloud Functions require Blaze. Firebase Storage is not initialized, so its rules could not be deployed. Initialize Storage and deploy `npm run deploy:storage-rules` only if the project will use a bucket.

## Checklist disposition

| Area | Source status |
|---|---|
| User data isolation | Tenant/gym-scoped rules present; finer document schema validation remains. |
| Database/storage | Firestore catch-all deny; Storage client access denied. |
| Server-side validation | The public check-in function validates core fields and determines the attendance timestamp. Collection-specific schema checks remain. |
| Sanitization | Admin HTML is escaped; check-in content is rendered as text. |
| File uploads | Storage uploads are denied; CSV import limits size and row count. |
| Server-side permissions | Firestore rules and callable owner checks enforce authorization. |
| Frontend IDs | IDs select records but do not establish owner/admin authority in Firestore rules. |
| Admin routes | Admin page checks verified account; Firestore rules protect admin writes. |
| Debug/errors | Flutter debug banner is disabled. Admin auth errors are generic; Flutter release artifact not inspected. |
| Injection | No SQL interpolation found; Firestore access uses SDK queries. |
| Login rate limits | Firebase Auth provider controls only; verify project-level abuse protections. The public function has a best-effort per-instance throttle. |
| Secrets | No server secret belongs in browser config. Git history unavailable; Firebase browser key needs API/referrer restrictions. |
| Headers/CORS | Hosting headers/CSP added; public function CORS allowlist added. CORS does not stop non-browser clients. |
| Authentication | Firebase Auth is used for the app/admin; public kiosk check-in intentionally has no user session. |
