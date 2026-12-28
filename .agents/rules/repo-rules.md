---
activation: always_on
---

# MusicFlow Permanent Repository Rules

- Never commit secrets, build outputs, logs, or temporary files (`.env`, API keys, tokens, cookies, `*.jks`, `*.keystore`, `keystore.properties`, `google-services.json`, `data/`, `*.apk`, `*.aab`, `*.exe`, `*.zip`, `public/dist/`, `*.log`).
- Check the staged diff for secrets before every commit. Never print secret values.
- Make small commits with clear Conventional Commit messages (`feat:`, `fix:`, `docs:`, `chore:`).
- Update `README.md` and `CHANGELOG.md` when behavior changes.
- Run tests (`npm test`) and start the app (`node server.js`, check `/health`) before saying a task is done.
- Ask the user before deleting files, adding dependencies, rewriting git history, force-pushing, or pushing to `main`.
