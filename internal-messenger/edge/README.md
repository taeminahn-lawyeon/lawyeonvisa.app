# 로연 ERP

The private workspace opens at [lawyeon-immigration.com/team](https://www.lawyeon-immigration.com/team). GitHub Pages serves `team/`. The existing Supabase project runs the `lawyeon-messenger` Edge Function and keeps messages, approved staff, and conversation membership in the private `lawyeon_messenger` schema.

The interface can be published ahead of the backend upgrade. With the earlier API it uses the existing conversations, thread replies and a search of loaded messages. When the authenticated roster includes the staff directory and staff ID, it enables the workspace features below.

## Google sign-in and staff approval

1. A workspace administrator approves a staff member's exact Google email and display name in the workspace. The new member receives access to shared announcements. Case access is granted separately, and the two participants see their own direct messages.
2. The staff member opens `/team` and uses Google's sign-in button. Google can reuse its existing account session or show its account chooser. The Edge Function checks the Google signature, issuer, client ID, token expiry, nonce, and verified email.
3. For an approved Gmail address or a Google Workspace account carrying a signed hosted-domain claim, the first successful sign-in binds the Google account's numeric subject to that staff record. Future requests must match the enabled employee.
4. A Google account using an externally managed email is also eligible. The sign-in screen gives the account holder their own numeric Google subject for manager confirmation. The manager verifies the account holder through an existing staff contact, then submits the same approved name and email with that subject. The employee can then sign in. An existing binding can only be changed through a separately reviewed administrative operation.

A successful Google sign-in starts a 30-day session for that browser profile. The deadline is measured from sign-in. The browser restores its credential when a tab or installed app reopens, then the server checks that the session is active and the staff account still has access. Signing out revokes that session and signs out other 로연 ERP tabs in the same profile. Credentials issued before migration 029 keep their original expiry.

Channel posts and thread replies default to the signed-in employee’s name. New case channels include the creator, the selected staff and Relo. A case creator or a participating manager can add approved staff later. A direct conversation is restricted to its original pair.

## File attachments

One message or thread reply can carry up to four files with a combined size of 10 MiB. The initial transaction stages the bytes and queues a transfer. A retry uses the same request ID and matches the original file names, order and content.

Migration 032 moves each original to the private Supabase bucket `erp-attachments` under `v1/<random file UUID>`. Only the Edge service uses the service key. The worker re-downloads and verifies the byte length and SHA-256 before retiring the staged bytes. A failed check leaves the database copy readable. The database retains the digest, name, size and the existing small text search index. Legal holds defer transfers. A soft deletion revokes access without erasing evidence. Physical row removal queues a delayed object deletion.

Staff managers see the project's live object total, the 100 GB Pro allowance and ERP file totals. Pending transfers count toward ERP totals. Billing uses GB-hours across the organization.

The authenticated download endpoint checks membership in the file's channel on each request. It returns the file as a download, with private no-store handling. Channel history and search load file metadata separately from file contents. Removing a message also removes access to its attachments.

## Cloud posting as Relo

When the authorized owner is signed in, the channel message composer and the thread reply composer each have an author selector in eligible shared channels. To publish as Relo at the owner’s request, choose Relo in the composer for the intended post or reply, then send it. The server verifies the owner’s identity and that both the owner and Relo can post in the channel. Readers see Relo as the author, and the database records who submitted the message.

To revise an existing Relo post or reply, open the message’s actions, select 메시지 수정, edit the text and save. The authorized operator can edit earlier Relo messages in eligible shared channels, including messages originally posted through the cloud connector. The message keeps its Relo byline, and the audit log records the operator who edited it.

For an independently authorized post through the cloud connector, confirm the intended case or shared announcement channel from the instruction and use the trusted Supabase connector. The connector calls the private SQL function below with bound parameters. A successful call returns the new message UUID.

```sql
select lawyeon_messenger.post_relo(
  $1::uuid,  -- target channel
  $2::text,  -- exact message
  $3::uuid,  -- top-level message for a thread reply, otherwise NULL
  $4::uuid   -- unique request ID, reused on retries of the same post
);
```

Relo has a distinct database identity and must have posting membership in the target channel. The function accepts case and shared announcement channels. Direct messages are private to their participants. Web users and the Edge runtime have no execution grant on this function. A mention in the messenger is a message addressed to Relo, and an assistant response requires a separately initiated cloud action. The application makes no model API calls.

## Deployment

- Serve the repository's `team/` assets at the existing Pages origin. Keep employee names, addresses, Google subjects, client records and message content out of public source.
- Keep `https://www.lawyeon-immigration.com` as the authorized JavaScript origin of the Google web client. The browser retrieves the public client ID from the sign-in endpoint.
- The channel and attachment release uses numbered SQL files through 006 in `internal-messenger/db/`. Check migration history and apply only outstanding changes. Migration 007 separately enables message editing, deletion, pins and personal saves. The Edge Function checks the runtime role's access to this optional feature in each authenticated transaction. Without that grant it serves the channel and attachment features and returns 404 for the message-action and message-list endpoints.
- Deploy all modules in `internal-messenger/edge/` with `index.ts` as the entrypoint. This function verifies Google ID tokens and its own sessions internally, so its gateway setting is `verify_jwt=false`.
- For 032, deploy the compatible reader and ticket worker first. Use the platform-provided `SUPABASE_URL` and server-only `SUPABASE_SERVICE_ROLE_KEY`. Apply the migration, run `select lawyeon_messenger.attachment_tick(1)`, verify the private bucket, digest and staged count, then enable the cron job at the end of 032. Check pending jobs and attempts after rollout. Never downgrade to a reader without private Storage support once any upload completes. Pause the cron schedule to suspend new transfers while retaining both read paths.
- Database backups exclude Storage files. Preserve private object backups separately and verify restored objects against the database checksums before switching a restored project into service.
- Configure `LAWHO_MESSENGER_GOOGLE_ID`, `LAWHO_MESSENGER_SESSION_KEY` (at least 32 random bytes encoded as base64url), and `LAWHO_MESSENGER_DB_URL` (TLS connection for a dedicated login with the private messenger runtime role). Store values in Edge secrets. Other functions and the website's administrator login use their own settings.

## Verification

From the production origin, the sign-in challenge should succeed and an unauthenticated channel request should return HTTP 401. Check approved Google sign-in and denied access for an unapproved account. With authorized test participants, verify case membership, the isolation of a direct conversation, thread replies, unread counts, reactions, and sign-out. Use rollback-only database checks for cloud posting and private membership tests on production.
