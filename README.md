# AEV Loan Portal

Web portal for the Alliance for Economic Vitality: loan products, borrowers, loans, payment schedules, payments, invoices and past-due alerts.

- `index.html` is the whole app (plain HTML and JavaScript, no build step). It is served by GitHub Pages at https://portal.allianceeconomicvitality.org.
- Data lives in Supabase (project `aev-loan-portal`). Only signed-in users listed in the `staff` table can read anything, and every change is written to `audit_log`. No loan or borrower data is stored in this repository.
- `community-map.js` is the Community map page (`#/map`, staff only): American Community Survey and 2020 Census overlays, a CDFI investment-area screen and AEV loan locations. Survey numbers come from api.census.gov and need a free Census API key, which staff paste into the page (stored in the `settings` table under `census`, with loan locations).
- `board.js` is the Board report (`#/board`). AEV and the AHE Catalytic Fund are legally separate, so each report covers one organization: total lending deployed, capital partners, headline portfolio health, pipeline by stage and impact totals, with no borrower names, aging, collections, salaries or credit data. Staff (admin, manager, editor, viewer) see it live and can present or print it; admins, managers and editors publish a frozen copy to a board. Board members sign in and see only the published reports for the boards they sit on (AEV, AHE or both, with a switch). Database: `supabase/014_board.sql`; invitations go through the `invite-staff` function with role `board`.
- The header's **Books** switch (AEV and AHE, AEV, AHE) sets the books filter on every staff page: Loans, Payments, Borrowers, Portfolio, Management, Reports, Accounting and the Board report. A loan is on AHE books until an assignment to AEV is executed, then on AEV books.
- `quickbooks.js` is the direct QuickBooks Online link (`#/quickbooks`, and "Post to QuickBooks" on Reconciliation). AEV and AHE each connect their own company. See "QuickBooks link" below.
- `supabase/` holds the database schema and access rules. Starting data is kept outside the repository.
- The Supabase key in `index.html` is the publishable key, which is meant to be public; access is enforced by row level security.

To add a staff member: insert their email and role (`admin`, `editor` or `viewer`) into `staff_invites`, then invite them from Supabase → Authentication → Users.

## QuickBooks link

Payments and advances are posted as journal entries when someone reviews them and clicks Post; nothing is sent automatically. The `quickbooks` edge function checks each one against the database (role, books, amount, start date, not already posted) and a unique key in `qb_posts` prevents double posting. The file exports still work for a company that isn't connected.

To turn it on:

1. Run `supabase/017_quickbooks_link.sql` and deploy `supabase/functions/quickbooks` (both files, with JWT verification off like the other functions; the function checks the signed-in user itself).
2. At developer.intuit.com, using an AEV-owned login, create an app for QuickBooks Online (Accounting). Add the redirect URL `https://portal.allianceeconomicvitality.org/quickbooks-callback.html`. Use the same address for the launch, reconnect and disconnect links, and `https://portal.allianceeconomicvitality.org/integration-terms.html` for the terms and privacy links. Intuit's compliance questionnaire unlocks the production keys.
3. Add the edge function secrets `INTUIT_CLIENT_ID` and `INTUIT_CLIENT_SECRET`. To practice against Intuit's sandbox companies, use the development keys and set `INTUIT_ENV` to `sandbox`; remove it for the real books.
4. In the portal, open QuickBooks, connect each company with a QuickBooks administrator login, choose its accounts, and set the first date not already entered by hand.

QuickBooks tokens are encrypted with a key derived from the client secret and are readable only by the edge function. Changing the client secret means reconnecting both companies.

Tests: `node --experimental-strip-types --test tests/quickbooks.test.mjs` (Node 22 or later).

## Security notes

- This repository is public. Never commit real loan, borrower, capital or salary data, bank details, or any secret key. `.gitignore` blocks the known data files (`002_seed.sql`, `009`, `012`, `013b`, `015b`). Edge function secrets (`RESEND_API_KEY`, the service role key) live only in Supabase.
- The page sets a Content-Security-Policy (meta tag; GitHub Pages cannot send headers) that limits where scripts load from and where data can be sent: this Supabase project, the Census APIs, the map tiles and jsDelivr. If you add a new outside service, add it to `connect-src` or `script-src` in `index.html`, or that feature will be blocked.
- Third-party scripts from jsDelivr (supabase-js, Leaflet, Tesseract) are pinned to an exact version with a Subresource Integrity hash. When upgrading one, update the version and the `integrity` hash together (`curl -s URL | openssl dgst -sha384 -binary | openssl base64 -A`).
- Signed-in users are signed out after 30 minutes without activity in any portal tab.
- Bank or ACH instructions should not be emailed in plain text. See the security review in the project files for options.
