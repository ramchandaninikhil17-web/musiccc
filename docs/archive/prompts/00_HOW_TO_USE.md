# How to use these prompts (read first)

## Which AI for what
| Job | Best choice | Why |
|---|---|---|
| Read the WHOLE project and write the issue list + prompts | **Claude (chat, with the zip uploaded)** or **Gemini Pro (1M context)** | They can read the full code at once. Run both and merge the lists — different models catch different bugs. |
| Apply fixes inside your folder | **Antigravity** — pick the strongest Gemini Pro or Claude model in its model dropdown | It edits files, runs tests and the browser for you. The model list changes, so look at the dropdown. |
| Second opinion on risky changes (security, Android) | A different model than the one that wrote the fix | Catches the author's blind spots. |

## Antigravity settings for this project
1. **Do NOT use Turbo / auto-run terminal mode.** This repo spawns processes, downloads binaries and installs APKs. Keep approvals ON (Strict/Secure mode).
2. `git init` + commit **before every prompt**. If a fix is bad: `git reset --hard`.
3. One prompt = one fresh chat/agent. Don't stack prompts in one conversation.
4. Paste prompts in this order: `01` (audit, read-only) → `02`..`06` (fix by layer) → run tests → send the new zip back to me → `07` + `08` final prompts.
5. Always tell it: "Run `node test/<name>.test.js` before and after. Do not claim something is fixed unless you ran it."

## Order
1. `01_MASTER_AUDIT_PROMPT.md` — produces `AUDIT/ISSUES.md` + `AUDIT/FIX_PROMPTS.md` (it writes the fix prompts for you).
2. `02_BACKEND_SERVER.md`, `03_FRONTEND_UIUX.md`, `04_ANDROID_APK.md`, `05_WINDOWS_EXE.md`, `06_TESTS_QA.md`
3. `07_FINAL_APK_PROMPT.md`, `08_FINAL_EXE_PROMPT.md` (drafts — send me your zip after steps 1–2 and I'll tailor them to what is left).
