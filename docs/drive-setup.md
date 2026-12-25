# Google Drive setup

The Google Drive connection is separate from YouTube sign-in. No Drive OAuth client is currently bundled. Do not paste passwords, cookies, client secrets or downloaded OAuth JSON into chat or commit them to Git.

1. In [Google Cloud Console](https://console.cloud.google.com/), select or create a project and enable **Google Drive API**.
2. Configure the OAuth consent screen. If the app is in testing, add the Google account you will use as a test user.
3. Create an OAuth client with application type **Desktop app**, not Web application. Google provides a Client ID and Client Secret. Auralane uses the system browser, a random loopback port and PKCE; no website callback needs to be hosted.
4. In Auralane, open **Settings > Library and sync > Encrypted backups and device sync**. Enter and save a backup password of at least 12 characters. Then fill the Google Desktop OAuth Client ID and Client Secret fields and select **Connect Google Drive**.
5. Complete authorization in your browser. Return to Auralane and check that the connection status changes to connected. Select **Sync now**, then **List cloud backups** to verify an encrypted backup was uploaded.
6. On another device, use the same Google OAuth application, Google account and backup password. Listening counters merge; replacing local queues/playlists requires the explicit restore confirmation.

Only `https://www.googleapis.com/auth/drive.appdata` is requested. Backups are stored in the app's hidden application-data folder, not normal Drive documents. They contain local playlists, queue and listening records, not authentication cookies or downloaded music. Tokens and the saved password use the existing OS-backed encrypted vault. Losing the backup password prevents decryption.

The local automated checks cover PKCE state validation, token renewal, multipart upload framing, download, encrypted snapshots, idempotent listening merges and disconnection. A real Google account upload/restore cannot be marked verified until the OAuth application is configured and the user authorizes it.

References: [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app), [Drive application-data storage](https://developers.google.com/workspace/drive/api/guides/appdata).
