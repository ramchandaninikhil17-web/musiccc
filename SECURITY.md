# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `4.0.0-OLEDPro` (`repo-cleanup` / latest) | Yes |
| `< 4.0.0` | No — please upgrade |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities via GitHub's **Private Vulnerability Reporting** (Security tab on the repository) or contact the maintainer (`@ramchandaninikhil17-web`) directly with:
- Affected component and file path
- Steps to reproduce (without posting real API keys, tokens, or personal data)
- Potential impact

We will acknowledge receipt and work on a fix promptly.

## Security Design Notes

- **No hardcoded API keys:** Gemini AI keys are user-supplied in browser `localStorage` (`mf_geminiApiKey`) and sent per request via `X-Gemini-Key` / `x-goog-api-key`. Backend storage strips and scrubs `geminiApiKey`.
- **Network protections:** Host-header DNS-rebinding guard (`421`), strict CORS origin allow-list, HTTPS-only SSRF blocking on outbound fetches, TLS verification enabled by default (`MUSICFLOW_INSECURE_TLS=0`), and optional LAN PIN gate (`MUSICFLOW_PIN`).
- **Signing secrets:** Android release builds read `KEYSTORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD` strictly from environment variables.
- **Known dependency status:** `proxy-addr` (Critical) and `body-parser` (High) have been patched via `npm audit fix`. Two moderate transitive advisories remain in `qs@6.15.5` under `express@4.22.2` (latest Express 4.x release).
- **Historical secret hygiene:** Commits prior to `77bea92` in repository history contained `keystore.properties` and hardcoded Android signing password literals. Anyone maintaining or forking the release keystore should rotate those passwords.
