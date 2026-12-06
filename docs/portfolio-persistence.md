# Portfolio admin persistence
The production site is https://harsha10003-portfolio.vercel.app/. Use its /admin dashboard. **Save** updates the cloud draft, **Preview** shows the draft, and **Publish Live** changes what visitors see. Refreshing or restarting the deployment does not discard a confirmed cloud save.

## Hosting setup
- Use the existing Supabase project and `public.portfolio_store` row with ID `portfolio_main_db`. Preserve any existing row. The hosted app never auto-seeds or overwrites an empty store from a deployment snapshot.
- Set `SUPABASE_URL` and a server-only `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`) in the Vercel team's Production environment. Keep the key out of browser code and version control. A server-role key is needed to read and write the private table.
- If this is a new database, create the table using `docs/portfolio-store.sql`, then run `node scripts/init-portfolio-store.js [path-to-backup.json]` in a trusted environment with the above Supabase credentials and a securely configured `ADMIN_USERNAME` and `ADMIN_PASSWORD`. With no argument the script uses the checked-in public profile seed; if you have a recent exported backup, prefer that. The script cannot overwrite an existing row and never prints the key, password or profile.
- Redeploy after any environment change. In the admin dashboard, check **System → Cloud Status**. An unavailable or unconfigured store now returns an error instead of reporting a temporary save as successful.

Local development with no Supabase variables can still use the JSON store. The GitHub Pages site is a static mirror; it requests the live canonical profile when available and cannot save changes. This database stores portfolio content and media references, not the contents of binaries uploaded to the old temporary filesystem.

## Uploaded achievement proof

- The upload route extracts text in temporary storage, then saves the bytes in
  the private Supabase Storage bucket `portfolio-private-documents`. The server
  verifies that the bucket is private; on first use it attempts to create it
  with the existing server role if it is missing.
- If the production role cannot provision buckets, create that bucket as
  **private** in the project's Storage dashboard. Do not grant anonymous
  Storage access. Draft links need an admin session; the public website serves
  proof only when a published entry explicitly links to that document.
- Uploads made before this version may have metadata without durable file
  contents. If an old link no longer opens, upload the original again.
