# Production /team deployment
- Serve repository `team/` unchanged over GitHub Pages. Never add case data, credentials or staff rosters to these assets.
- Authorize JS origin `https://www.lawyeon-immigration.com` (path omitted). Use existing Google client; no shared admin auth changes.
- Deploy only this function as `lawyeon-messenger` to the existing Supabase project. Its Google/OAuth and app sessions are verified inside the function; do not change JWT settings for other functions.
- Required Edge secrets: LAWHO_MESSENGER_GOOGLE_ID, LAWHO_MESSENGER_SESSION_KEY (32+ random bytes base64url), LAWHO_MESSENGER_DB_URL (TLS, dedicated LOGIN granted ONLY lawyeon_messenger_runtime; no postgres password/service role).
- Keep empty until real Google token verification and Google subject enrollment can be completed in a controlled flow. Neither previews nor main should be announced until staff login, denied access, message/post/thread and re-entry have been checked. No browser local/session storage for credentials, no new hosting or DNS.
