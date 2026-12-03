# Supplier Compliance Phase 1 tests (isolated)

These tests run migration 0306 on an in-process PostgreSQL (PGlite). They never connect to Supabase, so they cannot send mail, fire webhooks or touch live data.

- `baseline.sql`: a stand-in for the live schema that 0306 depends on (auth stubs, roles, grants, partner tables, helper functions).
- `test.mjs`: baseline + 0255 + 0306, then 106 security and behaviour checks. Each check runs as the right role (admin, staff, supplier A, supplier B) and is rolled back afterwards. Results are written to `results.json`.
- `preview_test.mjs`: 0307, the admin "View portal as supplier" preview (read-only, drafts shown to admins only, nothing signable).
- `window_test.mjs`: 0308, the 3-day signing window before an unsigned blocking agreement locks the portal.
- `deploy_test.mjs`: running 0306 twice, the abort guard, rollback restoring the old flow, and rollback refusing after a publication.

Run from this folder:

```
npm install
node test.mjs
node preview_test.mjs
node window_test.mjs
node deploy_test.mjs
```

All names, emails and companies in the fixtures are fictional.
