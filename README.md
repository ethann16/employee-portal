# Employee Document Portal

A free, online place where employees upload Excel spreadsheets and documents, and the administrator sees every submission on a live dashboard.

- **Employees** sign in with Google, upload files (drag and drop), upload new versions, and see only their own submissions and the status/notes you give them.
- **Administrator** sees every file in one table with employee, document, file type, version, upload date/time and status. Search and filter by employee, date, file name, type and status. Preview spreadsheets right in the browser, open, download, view version history, change status, export the list to CSV, approve people, and move files to a Trash you can restore from.
- **Live**: new uploads appear on the dashboard within a second or two, with a pop-up notice. No refresh needed.
- **Nothing is ever overwritten**: each upload is saved as a new version. Employees cannot delete anything. Admin deletes go to the Trash first; "Delete forever" needs a second confirmation.

---

## 1. Technology stack (all free, no credit card)

| Piece | Service | Why |
|---|---|---|
| Website | **GitHub Pages** | Free static hosting with HTTPS, reachable from any computer. |
| Sign-in | **Supabase Auth + Google** | Employees use their existing Google account. No passwords to manage. |
| Database | **Supabase Postgres** | Stores who uploaded what, when, versions and status. |
| File storage | **Supabase Storage** (private bucket) | The actual Excel/PDF/Word files. Persistent cloud storage, not the browser. |
| Live updates | **Supabase Realtime** | Pushes database changes to the open dashboard instantly. |
| Spreadsheet preview | **SheetJS** (free library, loaded in the browser) | Shows .xlsx/.xls/.csv contents without downloading. |

There is no server for you to run or pay for. The website is plain HTML/CSS/JavaScript that talks directly to Supabase; all security is enforced inside Supabase by database rules (Row Level Security), so it holds even if someone inspects the website code.

## 2. How it fits together

```
 Employee's browser ─┐                         ┌──────────── Supabase (free project) ────────────┐
                     │  1. Sign in with Google │  Auth      → checks Google account               │
 Admin's browser ────┼────────────────────────►│  Database  → profiles, documents, versions       │
 (GitHub Pages site) │  2. Upload file         │  Storage   → private "submissions" bucket         │
                     │  3. Save file record    │  Realtime  → pushes "new upload" to the dashboard │
                     │◄─── 4. live update ─────│  Security rules decide who can see/do what       │
                     └                         └───────────────────────────────────────────────────┘
```

1. A person signs in with Google. The first time, a profile is created with status **Waiting for approval**. You approve them in the **Employees** tab.
2. An employee uploads a file. It's stored at `employee-id / document-id / random-id.xlsx`, so files are organized by employee and a new upload can never replace an old one.
3. A version record is saved (file name, size, date/time, uploader's name, version number assigned automatically).
4. Supabase Realtime tells your open dashboard, which updates immediately.

Security rules (in `supabase/schema.sql`):
- Employees can only read and add to **their own** documents and folder. They can't see anyone else's files, change status, approve themselves, or delete anything.
- Only active administrators can see everything, change status, move to trash, restore and permanently delete.
- Only the approved file types (`xlsx xls xlsm csv pdf docx doc txt png jpg jpeg`) up to 50 MB are accepted.
- Stored files have no "update" permission at all, so they can't be overwritten.

## 3. Free-tier limits (read this first)

Supabase Free plan (from supabase.com/pricing, December 2026):

| Limit | Free plan | What it means for 6–9 employees |
|---|---|---|
| File storage | **1 GB total** | Roughly 2,000–10,000 typical spreadsheets (100–500 KB each). Old versions count too. The dashboard shows how much is used. |
| Max file size | **50 MB per file** | Plenty for normal Excel files. |
| Bandwidth (egress) | **5 GB / month** (+5 GB cached) | Each preview/download counts. Downloading 500 KB files 10,000 times a month is about 5 GB. |
| Database | 500 MB | File records are tiny; this will not be your limit. |
| Users | 50,000 monthly active | Not a concern. |
| Live connections | 200 at once | Not a concern. |
| **Pausing** | **Project pauses after 7 days with no activity** | Files are **not** lost, but the site stops working until you click "Restore" in the Supabase dashboard. The included GitHub Action (step 8) keeps it awake automatically. |
| Projects | 2 free active projects | You need one. |

GitHub Pages: free for **public** repositories (1 GB site size, 100 GB/month bandwidth, far more than this site needs). The repository being public only exposes the website code, which has no secrets in it. Your files and data stay private in Supabase. If you want the code private too, see "Alternative hosting" at the end.

Free plans have no uptime guarantee and no automatic backups you can download. **Download anything critical periodically** (the "Export list" button plus file downloads). If you outgrow 1 GB, Supabase Pro is $25/month, or delete old files from the Trash to free space.

---

## 4. Deployment, step by step (about 30–40 minutes, once)

You'll create three free accounts/settings: Supabase, a Google sign-in key, and GitHub Pages. Keep a text file open to paste values into as you go.

### Step 1: Create the Supabase project

1. Go to **https://supabase.com** → **Start your project** → sign in with GitHub (no credit card).
2. Click **New project**. Choose any name (e.g. `employee-portal`), create a strong database password (save it), pick the region closest to you, keep the **Free** plan, and click **Create new project**. Wait about 2 minutes.
3. Click **Connect** at the top of the project page (or go to **Project Settings → API Keys**) and copy:
   - **Project URL**: looks like `https://abcdefgh.supabase.co`
   - **Publishable key** (starts with `sb_publishable_`) or, if shown instead, the **anon public** key (long string starting with `eyJ`).
   - Never use the **secret** / **service_role** key in the website.

### Step 2: Create the database, storage and security rules

1. In Supabase, open **SQL Editor** (left sidebar) → **New query**.
2. Open `supabase/schema.sql` from this project, copy **all** of it, paste it in, and click **Run**. You should see "Success. No rows returned."
3. Check **Storage** in the sidebar: a private bucket named `submissions` now exists.

### Step 3: Create the Google sign-in key

1. Go to **https://console.cloud.google.com** and sign in with your Google account (free, no billing needed for sign-in).
2. Top bar → project picker → **New project** → name it `Employee Portal` → **Create**, then select it.
3. Search for **Google Auth Platform** (or go to **APIs & Services → OAuth consent screen**) → **Get started**:
   - App name: your company name. User support email: your email.
   - Audience: **External**. Contact email: your email. Agree and **Create**.
4. Go to **Audience** → click **Publish app** → **Confirm**, so any of your employees' Google accounts can sign in. (This app only asks for name and email, so Google does not require a review.)
5. Go to **Clients** → **Create client**:
   - Application type: **Web application**, name `Employee Portal`.
   - **Authorized redirect URIs** → **Add URI** → paste your Supabase callback URL: `https://YOUR-PROJECT-ID.supabase.co/auth/v1/callback` (it's also shown in Supabase on the Google provider page in the next step).
   - Click **Create**, then copy the **Client ID** and **Client secret**.

### Step 4: Connect Google to Supabase

1. In Supabase: **Authentication → Sign In / Providers** → **Google** → turn it **on**.
2. Paste the **Client ID** and **Client secret** → **Save**.

### Step 5: Put the code on GitHub and turn on the website

1. Go to **https://github.com/new**. Name it `employee-portal`, choose **Public**, click **Create repository**. (Skip this if Claude already created the repository for you; just make sure it's Public: **Settings → General → Danger Zone → Change visibility**.)
2. If you're uploading yourself: on the new repository page click **uploading an existing file**, drag in **everything inside this folder** (`index.html`, `css`, `js`, `supabase`, `.github`, `README.md`, `.nojekyll`), and click **Commit changes**.
3. Edit `js/config.js` on GitHub (open it → pencil icon) and replace:
   - `https://YOUR-PROJECT-ID.supabase.co` with your **Project URL**
   - `YOUR-PUBLISHABLE-OR-ANON-KEY` with your **publishable/anon key**
   - `Document Portal` with your company name (optional)
   then **Commit changes**.
4. **Settings → Pages** → under "Build and deployment", Source: **Deploy from a branch**, Branch: **main**, folder **/ (root)** → **Save**.
5. After 1–2 minutes the page shows **"Your site is live at https://YOUR-GITHUB-NAME.github.io/employee-portal/"**. Copy that address.

### Step 6: Tell Supabase your website address

1. In Supabase: **Authentication → URL Configuration**.
2. **Site URL**: paste your GitHub Pages address, e.g. `https://yourname.github.io/employee-portal/`.
3. **Redirect URLs** → **Add URL** → paste the same address → **Save**.

### Step 7: Make yourself the administrator

1. Open your website address and click **Continue with Google**. You'll see "Waiting for approval". That's expected.
2. In Supabase **SQL Editor → New query**, run (with **your** Google email):
   ```sql
   update public.profiles set role = 'admin', status = 'active'
   where email = 'your.email@gmail.com';
   ```
3. Back on the website, click **Check again**. You now see the **Administrator dashboard**.

### Step 8: Keep the free project from pausing

1. In your GitHub repository: **Settings → Secrets and variables → Actions → New repository secret**.
   - Name `SUPABASE_URL`, value: your Project URL.
   - Name `SUPABASE_ANON_KEY`, value: your publishable/anon key.
2. Go to the **Actions** tab → enable workflows if asked → **Keep Supabase awake** → **Run workflow** once to test. It should finish with a green check. It then runs every 3 days on its own.
   (GitHub stops scheduled workflows in repositories with no commits for 60 days; it emails you first, and one click re-enables it.)

### Step 9: Invite your employees

1. Send employees your website address.
2. Each one clicks **Continue with Google**. They appear in the **Employees** tab as "Waiting for approval" (you'll get a live pop-up).
3. Click **Approve**. Their screen switches to the upload page automatically.

### Step 10: Check that everything works

- [ ] On another computer or phone (or a private browser window), sign in as an employee (or use a second Google account) and upload a spreadsheet.
- [ ] Your dashboard shows it within a few seconds without refreshing, with a pop-up notice.
- [ ] Click the eye icon to preview it, and download it.
- [ ] Upload a new version from the employee page ("New version"). The version number goes up and **History** shows both.
- [ ] Close every browser, come back later and sign in again. The files are still there (they live in Supabase Storage, not your browser).
- [ ] As the employee, confirm you can't see other people's files.

---

## 5. Everyday use

- **Months view (admin home):** pick the year with the arrows, click a month (January–December) to open its folders (Documents, Computations, Quotations, Purchase Orders, Deliveries, Invoices & Billing, Collections, Procurements, Bids, Schools, Contracts & Permits, Receipts & Expenses, Other), then click a folder to see its files. Each month also links to that month's logbook.
- **Choosing month and folder:** employees pick both when they upload. If something is filed in the wrong place, click the folder icon on its row to move it.
- **Changing the folder list:** edit `CATEGORIES` in `js/config.js` (rename, reorder or add folders) and commit the change on GitHub. The site updates in a minute or two.
- **Agency logbook:** a tab for typed entries rather than files. Types: Collection, Procurement, Bid, Quotation, Purchase Order, Delivery, Invoice, Expense, Other. Each entry has date, agency/customer, school, supplier, city, contact number, reference/PO/OR/invoice number, description, amount, amount paid, due date, bid price, status (Open, Pending, Awarded, Lost, Delivered, Billed, Paid, Completed, Cancelled) and notes. Employees see and edit their own entries; the administrator sees all entries and is the only one who can delete them.
- **Money tracking:** the logbook works out the unpaid balance (amount minus paid) for purchase orders, deliveries and invoices (money customers owe you) and for procurements and expenses (money you owe suppliers). The quick buttons show **Unpaid by customers**, **Owed to suppliers** and **Due in 14 days / overdue**; overdue rows are shaded red. The check-mark button marks an entry fully paid, and the plus button copies an entry (handy for repeat orders). The top cards show collections, spending, net, unpaid totals and your bid win rate (Awarded vs Lost).
- **Directory:** a shared list of agencies, schools, suppliers and customers with contact person, phone, email, city, address, TIN and notes (payment terms, delivery instructions). The logbook suggests these names as you type and fills in the city and phone. Each contact shows how many logbook entries mention it and its unpaid balance; click the count to open those entries. Everyone approved can add and edit contacts; only the administrator can delete them.

- **Status**: change the dropdown in each row (Submitted, Reviewed, Approved, Needs changes). "Needs changes" asks for a note that the employee sees on their page. A new upload sets the status back to Submitted.
- **Organize**: sort by any column, click **By employee** to group rows per employee, filter by employee, type, status and date range.
- **Export list**: downloads the current (filtered) table as a CSV for Excel.
- **Trash**: deleting moves a document (and all versions) to Trash; the employee no longer sees it. Restore it any time or **Delete forever** to free storage.
- **Remove someone's access**: Employees tab → **Disable**. Their past files stay on your dashboard.
- **Add another admin**: Employees tab → **Make admin**.
- **Upload your own files as admin**: the **My files** tab works exactly like the employee upload page.

There is also a step-by-step **Guide** inside the portal: More → Guide for administrators, and the Guide tab for employees.

## 5a. PhilGEPS tools

- **Bid tracker:** choose type *Bid* or *Quotation* in the logbook to fill in the PhilGEPS reference number, ABC (approved budget), your bid price, bid security, pre-bid conference, submission deadline and bid opening. The **Open bids** button lists them by the next date. Administrators get an 8:00 AM phone reminder up to 3 days before each date.
- **Import:** in the Logbook, press **Import**.
  - *Excel or CSV:* every row becomes an entry. The portal finds the header row and matches your columns (Date, Supplier, PO No., Particulars, Amount, and so on). It skips TOTAL rows. You can change any match and see a preview before adding. A sheet named after a type (for example "Collections") uses that type.
  - *PhilGEPS bid notice:* drop the printable Bid Notice Abstract PDF, or paste the notice text from the PhilGEPS website. A new Bid or Quotation entry opens with the reference number, agency, area, solicitation number, title, ABC, deadline, pre-bid, opening and contact filled in. Check the entry, then press Add entry. Scanned PDFs (pictures with no text) can't be read; paste the text instead.
- **Tax withheld:** government buyers usually withhold tax before paying. Enter it in *Tax withheld by buyer* so the balance comes out right. Totals appear on the Collected card (useful for BIR Form 2307).
- **Permits and certificates:** under More → Permits. Add each eligibility document with its expiry date and, optionally, the scanned copy. Reminders go out 30, 14, 7, 3 and 1 days before expiry, and every Monday once expired.
- **Backups:** More → **Download a backup** (or *Back up* on the storage card) saves one zip with every file version and all lists as Excel-ready CSV files. Do it weekly; the free plan keeps no backups.
- **Staying awake:** `.github/workflows/keep-supabase-awake.yml` pings the database every 2 days so the free project never pauses. No setup needed.

## 5b. Phone app and notifications

- **Install on a phone:** open the portal link. iPhone: Safari → Share → **Add to Home Screen**. Android: Chrome → ⋮ → **Install app**. It gets its own icon and opens full screen. The **Get the app** / bell button in the top bar shows these steps.
- **Turn on notifications (administrators):** open the installed app, tap the bell, then **Turn on notifications** and allow them. Use **Send a test** to check. Do this on each phone or computer you want alerts on. On iPhone this needs iOS 16.4 or newer and must be done from the installed app.
- **What you're notified about:** new uploads and new versions, new people waiting for approval, and a daily 8:00 AM summary of overdue unpaid invoices, purchase orders and deliveries.
- **Updates:** the app always loads the latest version when online, so changes pushed to GitHub reach every phone automatically. No reinstall needed.
- **How it works:** `supabase/003_notifications.sql` queues notifications from database triggers and a daily `pg_cron` job; the `send-notifications` Edge Function (`supabase/functions/send-notifications/index.ts`, deployed with *Verify JWT* off) sends them with web push. Its keys are created automatically on first use and stored in the private `push_config` table.

## 5c. Username and password logins (free)

The sign-in page uses usernames and passwords only. The administrator creates logins such as *bookkeeper* or *pos*. It uses Supabase's built-in password sign-in, which is included in the free plan. Google sign-in is hidden; adding `?google=1` to the link shows it again as an emergency way in. To switch Google off completely, turn off the Google provider in Supabase → Authentication → Sign In / Providers (only after the administrator has a working username login).

One-time setup:
1. Supabase → **SQL Editor**: run `supabase/005_usernames.sql`.
2. Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**. Name it `manage-users`, paste `supabase/functions/manage-users/index.ts`, deploy, then in its **Details** turn **Verify JWT** off. (The function checks itself that the caller is an active administrator.)
3. Supabase → **Authentication** → **Sign In / Providers** → **Email**: make sure it is enabled.

Everyday use: More → Employees → **Create login**. Usernames sign in as `<username>@users.imes.invalid` behind the scenes; that address can never receive mail, so passwords are reset by the administrator (**Reset password**), and people change their own under **My account** (tap your name at the top).

## 6. Files in this project

```
index.html                         the website page
css/styles.css                     look and layout
js/config.js                       your Supabase URL + public key (edit this)
js/app.js                          all app logic: sign-in, uploads, dashboard, live updates
vendor/pdfjs/                      PDF reader (Mozilla pdf.js) used to read PhilGEPS bid notices
supabase/schema.sql                database tables, security rules, storage bucket, realtime (full setup)
supabase/002_months_and_logbook.sql  update for months, folders, the logbook and the directory (only needed if you ran an older schema.sql)
supabase/004_philgeps.sql          bid dates, withheld tax, permits and their reminders
supabase/003_notifications.sql     phone notifications: subscriptions, outbox, triggers, daily reminder
supabase/functions/send-notifications/index.ts   Edge Function that sends the notifications
supabase/006_subfolders.sql        subfolders inside folders (provinces, schools, ...)
supabase/005_usernames.sql         username logins (Bookkeeper, POs, ...)
supabase/functions/manage-users/index.ts   Edge Function: admin creates logins and resets passwords
manifest.webmanifest, sw.js, icons/   make the site installable as a phone app
privacy.html                       privacy policy shown on the Google sign-in screen
.github/workflows/keep-supabase-awake.yml   keeps the free project from pausing
```

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| Page says "Almost there" | `js/config.js` still has the placeholder values (Step 5.3). |
| Google says `redirect_uri_mismatch` | The redirect URI in Google (Step 3.5) must exactly match `https://YOUR-PROJECT-ID.supabase.co/auth/v1/callback`. |
| After Google sign-in you land on `localhost` or the wrong page | Set **Site URL** and **Redirect URLs** in Supabase (Step 6). |
| "Something went wrong" after sign-in | `schema.sql` wasn't run, or failed. Run it again (it's safe to re-run). |
| "Access blocked: app is in testing" | Publish the Google app (Step 3.4). |
| Site stopped working after a quiet week | The Supabase project paused. Open supabase.com → your project → **Restore**. Then set up Step 8. |
| Dashboard badge says "Connecting" | Check your internet; it reconnects automatically. The page also refreshes data whenever you return to the tab. |
| Upload error "new row violates row-level security policy" | The person isn't approved yet, or the file type isn't allowed. |

## 8. Alternative hosting (if you want the code repository private)

GitHub Pages needs a public repository on a free GitHub account. To keep it private, use **Cloudflare Pages** or **Netlify** (both free, no credit card): create an account, choose "Import from GitHub", pick the repository, leave the build command empty and the output folder as `/`. Then use the address they give you in Step 6. Netlify also offers **app.netlify.com/drop**, where you can drag this folder in with no GitHub at all.

- `supabase/007_user_prefs.sql`: saves each person's folder order and sort choice (run once in the SQL Editor).
- `supabase/008_logbook_access.sql`: makes the Agency logbook private to the admin and accounts given Logbook access (e.g. bookkeeper); also fixes usernames not being saved on new logins.
