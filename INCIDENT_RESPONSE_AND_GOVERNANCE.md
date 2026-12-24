# INCIDENT_RESPONSE_AND_GOVERNANCE.md — Nodus

## 1. Incident Response Playbook (7 Stages)
1. **Detection:** Monitor `security_events`, `security_alerts`, failed-auth bursts, Supabase DB logs, and dependency advisories.
2. **Triage:** Classify severity (Critical / High / Medium / Low) and affected trust boundary.
3. **Containment:** Revoke compromised sessions/devices (`DELETE /api/v1/devices/:id`), rotate JWT/`service_role`/TURN/AI secrets, pause affected feature flags or routes.
4. **Investigation:** Inspect redacted audit logs (`security_events`, `audit_logs`, `moderation_actions`) without exposing plaintext messages.
5. **Recovery:** Re-issue rotated secrets, rebuild clean artifacts, verify RLS policies.
6. **User Communication:** Notify impacted users truthfully (scope, actions taken, recommended user steps).
7. **Post-Incident Review:** Update `THREAT_MODEL_AND_RISK_REGISTER.md` and add regression tests.

## 2. Internal Data Inventory
| Category | Storage | Purpose | Retention / Deletion |
|---|---|---|---|
| Account profile & settings | Supabase `profiles`, `user_settings` | Core identity & UX | Account lifetime + 7-day deletion grace |
| Messages & receipts | Supabase `messages`, IndexedDB / SQLite | Unified messaging | User/conversation delete policies |
| Sealed mesh bundles | Local store & `mesh_bundles` | Store-and-forward | Max 72h TTL / deleted on `RECIPIENT_PERSISTED` |
| Call metadata | `call_sessions`, `call_events` | History & diagnostics | User can hide own history; zero media recorded |
| AI usage metrics | `ai_usage_records` | Quota & cost control | Counts/tokens/cost only — zero raw prompts |
| Recovery codes & invites | `user_recovery_codes`, `group_invitations` | Account/group access | SHA-256 hashes only |

## 3. India DPDP & Privacy Governance Readiness
- Notice & explicit consent: `ask_before_cloud` AI default, opt-in mesh relay default `false`, opt-in AI memory default `false`.
- User rights workflows: `/api/v1/security/privacy/export` (48h expiring request) and `/api/v1/security/privacy/delete-account` (exact phrase confirmation + 7-day grace + honest disclosure on delivered copies).
- **Legal disclaimer:** Statutory compliance requires qualified legal review prior to public launch.

## 4. Responsible Disclosure
Report security vulnerabilities privately to the project owner before public disclosure. Do not test against third-party infrastructure or other users' accounts without authorization.
