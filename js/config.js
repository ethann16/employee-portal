// =====================================================================
//  Fill these in from Supabase > Project Settings > API (step 4 of the
//  setup guide). Both values are designed to be public: your data is
//  protected by the security rules in supabase/schema.sql, not by
//  hiding this key. NEVER put the "service_role" / "secret" key here.
// =====================================================================

export const SUPABASE_URL = "https://eomstklegvljsbncvpdx.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_oOWWnScSgNcClpKJHZlh3A_w8UZJ93z";

// Shown in the page header and sign-in screen.
export const COMPANY_NAME = "IMES Enterprises";

// Folders shown inside each month. Rename, reorder or add as you like;
// employees pick one of these when they upload.
export const CATEGORIES = [
  "Documents", "Computations", "Quotations", "Purchase Orders", "Deliveries", "Invoices & Billing",
  "Collections", "Procurements", "Bids", "Schools", "Contracts & Permits", "Receipts & Expenses", "Other",
];

// Currency used in the agency logbook (ISO code, e.g. PHP, USD).
export const CURRENCY = "PHP";
