# GymPulse Admin

Superadmin dashboard and backend. `admin-web/public/` contains the dashboard, `firebase/functions/` contains Cloud Functions, `firebase/` contains Firestore and Storage rules and indexes, and `cloudflare/` contains related Cloudflare worker code.

## Deploy
Install Firebase CLI and run `npm ci` in `firebase/functions`, then `npm run build`. Deploy using Firebase CLI from this repository root. Cloudflare worker deployment is managed from `cloudflare/`. Store production credentials in the deployment environment; do not commit `.env` files or service account keys.
