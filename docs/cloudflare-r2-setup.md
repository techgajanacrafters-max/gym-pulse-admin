# Cloudflare R2 gym images

GymPulse continues to use Firestore for structured cloud records. Gym logos and
gym UPI QR images and member photos are stored as objects in the `gympulse` R2
bucket; Firestore keeps only an `r2:` object reference for each image. The
Flutter source is shared by Android and web. The member form offers gallery and
camera selection, and member cards show the uploaded image.

## R2 bucket credentials

The account endpoint is `https://4252a58b96012fd64ebadbc420cdbe7e.r2.cloudflarestorage.com`.
The bucket is `gympulse` (do not append the bucket name to the S3 endpoint).
Create an R2 API token restricted to this bucket with object read/write access.
Keep its Access Key ID and Secret Access Key private.

Set the values as Firebase Functions secrets from a trusted terminal. The CLI
prompts for each value; do not paste the secret into source code or chat:

```powershell
firebase functions:secrets:set R2_ACCOUNT_ID
firebase functions:secrets:set R2_ACCESS_KEY_ID
firebase functions:secrets:set R2_SECRET_ACCESS_KEY
```

Configure the bucket's CORS rules using `cloudflare/r2-cors.json`. Add any other
production GymPulse web origins to `AllowedOrigins`. Android uploads use the
same signed URLs and do not need browser CORS. From a terminal with AWS CLI:

```powershell
aws s3api put-bucket-cors --endpoint-url https://4252a58b96012fd64ebadbc420cdbe7e.r2.cloudflarestorage.com --bucket gympulse --cors-configuration file://cloudflare/r2-cors.json
```

After the secrets and CORS are set, deploy the three callable functions:

```powershell
firebase deploy --only functions:createGymAssetUploadUrl,functions:createGymAssetDownloadUrl,functions:deleteGymAsset
```

The app requests signed URLs only after Firebase sign-in. Upload and download
URLs expire after ten minutes. The signed object key is scoped to the active
gym and image type. Existing Base64 gym images are retained until the owner
saves Gym Profile; that save uploads them to R2 and replaces their Firestore
values with object references.
