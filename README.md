# AEV Loan Portal

Web portal for the Alliance for Economic Vitality: loan products, borrowers, loans, payment schedules, payments, invoices and past-due alerts.

- `index.html` is the whole app (plain HTML and JavaScript, no build step). It is served by GitHub Pages at https://portal.allianceeconomicvitality.org.
- Data lives in Supabase (project `aev-loan-portal`). Only signed-in users listed in the `staff` table can read anything, and every change is written to `audit_log`. No loan or borrower data is stored in this repository.
- `community-map.js` is the Community map page (`#/map`, staff only): American Community Survey and 2020 Census overlays, a CDFI investment-area screen and AEV loan locations. Survey numbers come from api.census.gov and need a free Census API key, which staff paste into the page (stored in the `settings` table under `census`, with loan locations).
- `board.js` is the Board report (`#/board`). AEV and the AHE Catalytic Fund are legally separate, so each report covers one organization: total lending deployed, capital partners, headline portfolio health, pipeline by stage and impact totals, with no borrower names, aging, collections, salaries or credit data. Staff (admin, manager, editor, viewer) see it live and can present or print it; admins, managers and editors publish a frozen copy to a board. Board members sign in and see only the published reports for the boards they sit on (AEV, AHE or both, with a switch). Database: `supabase/014_board.sql`; invitations go through the `invite-staff` function with role `board`.
- The header's **Books** switch (AEV and AHE, AEV, AHE) sets the books filter on every staff page: Loans, Payments, Borrowers, Portfolio, Management, Reports, Accounting and the Board report. A loan is on AHE books until an assignment to AEV is executed, then on AEV books.
- `supabase/` holds the database schema and access rules. Starting data is kept outside the repository.
- The Supabase key in `index.html` is the publishable key, which is meant to be public; access is enforced by row level security.

To add a staff member: insert their email and role (`admin`, `editor` or `viewer`) into `staff_invites`, then invite them from Supabase → Authentication → Users.
