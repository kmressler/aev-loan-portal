# AEV Loan Portal

Web portal for the Alliance for Economic Vitality: loan products, borrowers, loans, payment schedules, payments, invoices and past-due alerts.

- `index.html` is the whole app (plain HTML and JavaScript, no build step). It is served by GitHub Pages at https://portal.allianceeconomicvitality.org.
- Data lives in Supabase (project `aev-loan-portal`). Only signed-in users listed in the `staff` table can read anything, and every change is written to `audit_log`. No loan or borrower data is stored in this repository.
- `supabase/` holds the database schema and access rules. Starting data is kept outside the repository.
- The Supabase key in `index.html` is the publishable key, which is meant to be public; access is enforced by row level security.

To add a staff member: insert their email and role (`admin`, `editor` or `viewer`) into `staff_invites`, then invite them from Supabase → Authentication → Users.
