# First-Time Setup Guide (Fresh University Deployment)

Follow this guide to set up The Great ERP on a **new Windows computer** from a **Master Template Backup**.

## 1. Install Prerequisites

Install Node.js 24 LTS, pnpm 12.28.0, PostgreSQL 17+, and 7-Zip as listed in [PREREQUISITES.md](PREREQUISITES.md).

## 2. Restore the Master Template

1. Plug in your external hard disk with the Master Template Backup (`.7z` or `.zip`).
2. Run `RESTORE.cmd` (or extract via `RESTORE.ps1`) into a clean folder, such as `C:\GreatERP\UniversityName`.

## 3. Run the First-Time Setup Wizard

1. Open `C:\GreatERP\UniversityName\Backup and Restore`.
2. Double-click **`SETUP.cmd`**.
3. Follow the guided steps:
   - **Step 1 (System Readiness):** Confirms Node.js, pnpm, PostgreSQL, and `pnpm-lock.yaml`.
   - **Step 2 (Dependencies & Build):** Runs `pnpm install --frozen-lockfile` and `pnpm build`.
   - **Step 3 (Environment Configuration):** Prompts for database host/port/name, a **dedicated least-privilege database role** (e.g., `great_erp_app`), and password. Automatically generates a fresh 48-byte `BETTER_AUTH_SECRET` and saves `.env`.
   - **Step 4 (PostgreSQL Initialization):** Uses your PostgreSQL admin account (`postgres`) once to create the dedicated role and database, then runs `pnpm db:migrate` to create all tables and mandatory system reference data (no mock users or fake records).
   - **Step 5 (First-Time SuperAdmin Bootstrap):** Starts the ERP locally, prints a **One-Time Setup Token** in the console, and opens `http://localhost:5173/setup` in your browser.

## 4. Create the First SuperAdmin in the Browser

1. On the **First-time setup** page (`http://localhost:5173/setup`), paste the **One-Time Setup Token** shown in the `SETUP.cmd` window.
2. Enter the initial SuperAdmin's **Full Name**, **Username**, and **Password** (minimum 8 characters), plus optional institution details.
3. Click **Complete first-time setup**.
   - The system atomically creates the SuperAdmin account, registers the `production` protected authority anchor, and **permanently closes** the `/setup` bootstrap endpoint.
4. Click **Continue to sign in** and sign in with your new SuperAdmin username and password.
5. Return to the `SETUP.cmd` window and press **Enter** to finish.
