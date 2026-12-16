# GymPulse requirements coverage

Compared with the supplied 10-page requirements PDF. Android/iOS scaffolding and package resolution completed. Analyzer and APK builds still need to be rerun successfully; this is not a runtime acceptance report.

| Area | Current state |
|---|---|
| Flutter/offline | Flutter source at repository root with Android/iOS scaffolding generated. App features have no network service dependency. Debug/profile manifests include Flutter tooling Internet permission; confirm it is absent from release. |
| Setup/auth | First-run gym and owner setup; six-digit PINs using salted PBKDF2-HMAC-SHA256; admin recovery phrase also PBKDF2-hashed; progressive sign-in throttling; five-minute background lock. |
| Roles | Admin and staff local accounts; staff and admin screens role-gated in UI. Not yet validated as route/action authorization on device. |
| Members | Profile fields include contact, dates, plan, address, emergency contact, health notes and photo; search/filter, edit, archive, QR code and membership history. |
| Plans | Four seeded plans; Admin can create/edit name, duration, price, admission fee, discount and enabled status. |
| Fees | Partial/full payment recording, payment methods, receipt IDs, renewal extension and PDF receipt. Dues screen lists outstanding balances. |
| Notifications | Local reminders at configured default offsets (7/3/1/0/-1/-7 days) plus a daily local due summary. Rules can be enabled/disabled. OS delivery and permission behavior require device verification. |
| Attendance | Manual and QR check-in, check-out, local history records, expired/frozen membership validation. |
| Analytics | Dashboard member/due/visit metrics, monthly collection chart, recent payments and outstanding amount. Advanced date filters, churn, attendance trends and exports are limited. |
| Backup/import/export | Password-derived AES-GCM `.gpbak` backup and restore; member CSV import/export; PDF receipts. Backup/restore must be tested on target devices. |
| Settings | Gym profile, theme, notification rules, staff enablement, plan enablement, backup and CSV tools. Language, tax/currency customization and configurable business settings remain incomplete. |
| Security | Local SQLite uses private app storage, bound user values and foreign keys. The database file itself is not SQLCipher-encrypted. No server APIs/CORS/HTTP security headers apply. |
| Release | `flutter pub get` succeeded. Analyzer crashed in the Dart LSP channel and APK build failed with `GradleWrapperMain`; wrapper JAR now exists. Re-run analyzer/build and device checks. |

## APK build

Install Flutter 3.38+/Dart 3.12+, Android Studio and SDK tools. Platform scaffolding is already present. From this folder run:

```powershell
flutter pub get
flutter analyze
flutter build apk --release
```

Expected APK: `build/app/outputs/flutter-apk/app-release.apk`.

For the analyzer LSP `FormatException`, close Android Studio/VS Code and retry from a fresh standalone PowerShell. If Gradle says `GradleWrapperMain` is missing, check that `android\gradle\wrapper\gradle-wrapper.jar` exists; rerun `flutter create . --platforms=android,ios --org com.gympulse` if it does not.
