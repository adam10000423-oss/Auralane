# Lyprio

Lyprio is not an anonymous public endpoint. Its current protocol requires an
authorized deployment URL and a 32-byte HMAC signing key. Auralane does not reuse
Metrolist's private deployment identity.

Configure these environment variables outside the repository before starting
Auralane, only after obtaining authorization from the service operator:

- `AURALANE_LYPRIO_URL`: HTTPS base URL, without credentials, query or fragment.
- `AURALANE_LYPRIO_KEY`: base64-encoded 32-byte signing key.

Do not paste the key into chat, commit it, or include it in screenshots. Restart
the application after configuration. Lyprio uses the existing lyrics-source
checkboxes; there is no new credential field in the player.

The adapter supports signed v2 requests, bounded pending polling, the documented
v1 fallback, MLX word/line/plain lyrics, TTML and LRC. Word timestamps are retained;
plain lyrics are not assigned invented timestamps. A missing configuration is
reported explicitly and does not block other providers.

`node --test scripts/test-lyprio.js` checks the protocol with a test signing key.
It is not proof of access to a real Lyprio deployment. Real connectivity is skipped
until authorized configuration is supplied.

Protocol reference: Metrolist's `LyprioLyricsProvider.kt` and MLX wire format,
inspected 2026-12-07. No private upstream keys are included.
