# Modules implementation audit

This audit follows [Modules.md](Modules.md). Provider workflows are available in the app after the corresponding integration is configured.

## 1. User and employee management

- **Employee management and accounts.** Admins can create, update and deactivate users. The team directory and HR registers use those accounts.
- **Departments and branches.** Users has Branches and Departments registers. Renaming an entry updates employee assignments and associated records.
- **Role and individual permissions.** Admin, manager, counsellor, HR and partner roles are scoped on the server. Admins can restrict individual accounts from specific areas. Record ownership and branch and department rules apply to API queries.
- **HR-only access.** The HR role can access its personnel scope, attendance, tasks, reports and account settings.
- **Attendance, leave, payroll and performance.** HR has registers for each. Payroll calculates net pay from gross pay, incentives and deductions.
- **Activity and login history.** Users has searchable audit and login views for authorized staff. Login history includes successful sign-ins and failed attempts for known active accounts.

## 2. Student management

- **Registration and profile.** Student records receive a unique record ID at creation. The ID appears in profile details and CSV exports.
- **Profile data.** Student profiles store personal, contact, guardian, passport, education, work, English proficiency and financial fields, plus country, course and university preferences.
- **Counsellor, status and follow-up.** The profile register supports assignment, lifecycle status, notes and dated follow-ups.
- **Communications and timeline.** The timeline combines record activity with scoped communications matched by student, converted lead, email or phone. Related applications, tasks and appointments appear in the profile.
- **Duplicates and CSV.** The server enforces tenant-level uniqueness for normalized student email addresses and uses the country-coded phone number for phone-only profiles. CSV import previews valid, invalid and duplicate rows. Student profiles can be exported and reimported with supported fields.

## 3. Lead and enquiry management

- **Capture.** Staff can create leads manually. Admins can publish a website enquiry form and assign incoming leads to a counsellor.
- **Integrations.** Meta Lead Ads and signed relay events feed the lead register. A new WhatsApp contact can create a lead with phone consent unset.
- **Management.** Leads track counsellor, source, status, score, follow-up date and lost reason. The pipeline supports moving leads by drag and drop or status control.
- **Lead views and imports.** Staff can combine filters, configure columns, switch between list and board, and save personal views. Lead CSV import previews matching contacts and validation errors. Possible duplicate leads can be opened for review.
- **Customization and follow-ups.** Admins can configure and archive additional stages in Settings. The lead editor opens a linked follow-up task with a date, assignee, contact method, and optional reminder. Lead views include the next pending follow-up.
- **Conversion and reports.** Conversion creates a linked student in one transaction. Reports show leads and conversions grouped by source, counsellor or branch.

## 4. Document management

- **Storage and folders.** The encrypted vault supports student and application folders. It uses PostgreSQL locally or configured R2/S3 object storage.
- **Categories.** The upload and editing screens support passport, academic, marks, transcript, language test, CV, bank, sponsor, experience, offer, admission, visa and receipt categories. Staff can enter custom categories.
- **Upload and preview.** Staff can select or drag in multiple PDF, PNG, JPEG and WebP files. The vault opens PDFs and images in the browser.
- **File operations.** Staff can download, replace and rename files. Managers can delete them. Replacement creates a new version and returns the document to Pending review.
- **Search, expiry and review.** The vault filters by student, application and verification status and searches names and categories. Documents can be verified or rejected and monitored for expiry.
- **Checklists and comments.** Application and visa checklists show missing, received, verified and expired categories. Staff can post attributed internal comments and view document activity.
- **External sharing.** Staff can issue expiring upload, view or download links for students, universities or vendors. A link can target a general student folder, an application folder or one document. Links can require a password, an emailed one-time code, or both.
- **Record access.** Staff can open a student's vault from the student record, a linked application or a converted lead.
- **Revocation and tracking.** Staff can revoke a link immediately. External uploads create in-app notifications. Link activity includes opens, verification, file views, downloads and uploads, with timestamps and document references where applicable.

## 5. Student applications

- **Records and admissions details.** A student can have multiple application records with university, course, country, intake and assigned counsellor.
- **Progress and fees.** Applications track submission date, deadline, status, amount and fee status.
- **Documents and history.** Application folders and checklists connect requirements to uploaded documents. Staff can review notes and history.
- **Offers and outcomes.** Application stages cover conditional and unconditional offers, admission and cancellation. Staff can record offer and admission dates and a cancellation reason. Offer letters are stored in the application folder.

## 6. Countries and universities

- **Catalogue.** Countries, universities and courses have dedicated registers. University profiles capture country, location, contact details and commission. Courses store duration, tuition, eligibility, English requirements, intake and deadline.
- **Reports.** Reports can be filtered and grouped by country, university and course and show scoped student and application counts.

## 7. Visa management

- **Visa cases.** Staff track checklist verification, appointments, interview information, submissions, fees, financial evidence and medical or insurance evidence.
- **Outcome, expiry and history.** A visa case records approval or rejection and expiry. Its timeline shows prior activity and linked documents appear through the checklist and vault.

## 8. Communications

- **External channels.** The Inbox handles WhatsApp, Instagram and Messenger threads, Resend inbound email or a signed email relay, and the website chat widget. Outgoing email uses SMTP or Resend. Social replies use the configured Meta Page.
- **History and internal chat.** The workspace records messages and calls and includes an internal team chat. Relevant communications appear in student and lead timelines.
- **Templates and bulk notifications.** Staff can save message templates. Managers can queue email and approved WhatsApp template broadcasts to opted-in leads or students. Delivery and skipped counts appear on the broadcast.
- **Reminders and replies.** Dated records generate follow-up and deadline notifications. Configured website chat rules can respond automatically to matching messages.

## 9. Sales and finance

- **Catalogue and pricing.** Services include counselling, application and visa charges and packages with listed inclusions.
- **Quotes and invoices.** Staff can select a student or lead or enter billing details directly. The editor supports multiple line items with quantity, price, description, discount and tax. The server calculates totals and locks invoice amounts once money has been received. Staff can print documents or confirm the recipient and email the saved document. Numbering and business details are configured under Settings → Billing documents.
- **Payments and expenses.** Payments can be filtered by method, status and date. Staff can enter a hosted HTTPS payment URL or generate a Razorpay link for the outstanding INR balance. Signed Razorpay events record receipts and processed refunds once, update balances and adjust any linked commission. Staff can cancel a link from the invoice.
- **Commission and reports.** Payments on partner-linked invoices generate commissions. Reports show revenue, pending payments and cash profit or loss by currency.

## 10. Vendors and partners

- **Directory and assignments.** Partner records support university, vendor and sub-partner entries with parent links. Assignments connect partners to students and applications.
- **Portal and uploads.** Partners sign in to decide their own active assignments and view their commissions. Staff can email a configurable invitation or copy an expiring activation link. Partners with the sub-partner permission can invite and see their own sub-partners. Vendors can upload through a folder-scoped external vault link.
- **Commissions and performance.** Commission records track approval and payment. A payment refund reverses the associated unpaid commission or flags recovery if the commission was paid. Reports show assignments, acceptances and commission totals per partner.

## 11. Tasks and workflows

- **Tasks.** Staff can create and assign tasks, set priorities and deadlines, schedule recurrence and link students, leads and applications. Admins can configure task boards, stages, completion stages, types and tags. Staff can switch among board, list and weekly calendar views, filter tasks, and archive or restore tasks according to their permissions.
- **Comments, reminders and escalation.** Tasks support timeline comments, due notifications and configured escalation when overdue by one day.
- **Automation and approvals.** Active rules can act on lead, call, deadline and invoice payment events. Workflows support tasks, notifications, lead stage changes, waits, branches and connected integration steps. Runs record their step history and resume saved waits. If the external destination cannot confirm delivery, the run stops for review. Named approvers can approve a task or return it to the assignee.

## 12. HR

- **Daily operations.** Staff can check in and out. Admins can configure full days, half days, off days, grace periods and check-in photo or location requirements. Evidence is encrypted and limited to authorized HR and admin accounts. Staff can request corrections, and reviewers can approve or return them. HR also manages leave, holidays, shifts, timesheets and employee expenses.
- **Pay and performance.** HR tracks payroll status, targets, performance scores and incentives. Reports can filter and group personnel information by department.
- **Operational boundary.** Payroll and expenses are tracked in the CRM. Bank disbursement and statutory filing are outside the implemented workflow.

## 13. Reports and analytics

- **Admissions.** Reports cover lead, student and counsellor performance, country, university and course, admission conversion and visa success.
- **Open work.** Reports list pending applications and missing, expired or unverified checklist items.
- **Finance and personnel.** Reports show revenue, pending payments, partner commissions, employee performance and branch activity. Report tables can be exported as CSV.
- **Dashboards and schedules.** Users can save their report filters and grouping, build private reports with custom dates and charts, and export chart data. Measures include first response, answered calls and completed tasks. Admins and managers can schedule a recurring admissions summary by email.
- **Forecast.** Lead records can hold an expected value, currency and closing date. The forecast uses configurable stage probabilities and compares cash collected to monthly per-person targets in the selected currency.

## 14. AI

- **Assistants and drafts.** AI Team includes CRM and student-query assistants, lead qualification, follow-up suggestions, email and WhatsApp drafts, and student and conversation summaries. Staff can create agents from templates, limit agent access by role and request review of generated drafts. Activity shows drafts and review decisions. A connected OpenAI speech account enables voice entry in the assistant.
- **Documents.** Staff can request AI classification and data extraction with a compatible model. The application checklist action combines verified vault metadata with draft suggestions for missing requirements.
- **Voice and counselling.** Configured Smartflo and AI speech connections support consented calls and transcription. Call review can summarize and score the interaction.

## 15. Security and platform

- **Tenant isolation.** Accounts, business records, documents, integration settings and provider events are scoped to their workspace.
- **Storage and identity.** Files are encrypted before storage. Password sign-in, authenticator MFA and company sign-in for linked Google Workspace or Microsoft Entra staff accounts are supported. Staff record access and public document grants are enforced by the backend.
- **Audit, APIs and webhooks.** Activity and login logs are available to authorized staff. The app provides authenticated REST endpoints, optional Swagger and signed provider callbacks.
- **Workspace configuration.** Settings search opens available account, business profile, notification, lead stage, billing, work-week, website and integration controls. Admins set a public name and accent for booking pages and choose whether to show support contacts. Staff choose which automatic internal reminders they receive.
- **Account setup.** Admins can set an initial password or issue a one-time activation link by email or for manual sharing. Invitations retain the configured role, branch, department and area restrictions.
- **Import, export and backups.** Student CSV import and scoped register/report exports are available. With backup settings enabled, the server creates, authenticates and retains encrypted PostgreSQL archives. R2/S3 documents need a matching provider-side backup plan.
- **Mobile.** The responsive CRM includes an installable mobile web app. A native app-store package has not been built.

## Deployment verification

- Connect real provider accounts to verify company sign-in, WhatsApp Business onboarding and templates, Facebook Page and Instagram login, external workflow steps, Razorpay refunds, Smartflo, email, R2/S3 and model behavior. The local provider tests use simulated responses.
- Enable the encrypted database backup job with the destination and key for the deployment. Verify a PostgreSQL restore and recovery of any separately stored R2/S3 files.

## Marro workflow comparison

The live review covered the dashboard, leads, follow-ups, contacts, opportunities, lead lists, email, and the sections from Appointments through Settings. The browser walkthrough opened forms and menus on the signed-in account. Product behavior that depends on saving settings, sending an invitation or calling a provider remains unverified in the reference workspace.

| Area | Observed workflows | Gaps in this CRM |
| --- | --- | --- |
| Leads and sales | Create and update leads, choose stages and owners, review duplicates, build fixed or refreshing lead lists, and track contacts and opportunities. Lead setup includes pipelines, fields, sources, tags, and routing rules. | The CRM includes separate contacts, companies and opportunities, lead and opportunity pipelines, lead tags, source-based rotation, shared lists, and duplicate consolidation. Consolidation archives the duplicate and includes its accessible history on the primary lead. |
| Documents and portal | Portal settings control visible progress stages, customer-facing labels, document requests, link duration, and message templates. | The lead portal accepts requested uploads on an expiring link. Staff can verify or reject files before conversion, and the student vault includes them after conversion. Consenting leads can receive the private link through a configured Meta-approved WhatsApp template. |
| Email | Campaigns, sequences, templates, and sender configuration are visible. Inbox review is deferred. | Timed email sequences support enrollment, opt-in checks, pause and cancellation. Gmail and Microsoft 365 sender consent require provider app setup. Inbox review remains deferred. |
| Provider connections | The integration directory includes WhatsApp Business, Facebook Messenger and lead ads, Instagram messaging, Gmail, Microsoft 365, and Google Calendar and Meet. | Connect buttons open provider authorization when the app is ready. First-time setup shows the provider dashboard and callback addresses and saves the workspace’s app credentials securely. Live provider verification requires registered provider apps. Meta Embedded Signup also requires HTTPS. |
| Appointments | Calendar controls include day, week, month and owner views. The booking form accepts a lead, slot, and meeting mode and has a review step. Weekly hours support per-day switches and breaks. Booking settings cover link addresses, appointment durations, location and buffer rules, questions, booking notice, and reminders. | Public bookings use CRM availability and optional workspace Google Calendar free/busy. Guests can cancel or reschedule through a private link. |
| Tasks | Board selection, board/list/calendar views, stage names and colours, completion stages, archive controls, and task types and tags. | Tasks can move between compatible active boards. Leads has a dedicated follow-up view. |
| Finance | Quote and invoice forms collect customer details, date, currency, line items, quantities and prices. Payments filter by method, status, and period. Settings cover GST details, document appearance and numbering, reminders, and Razorpay. | Line-item editing, basic tax, numbering, document email, automated invoice reminders and payment filters are available. INR Razorpay links reconcile payments and processed partial or full refunds. Additional GST document fields remain open. |
| Partners | Partner setup includes contact details and sub-partner permission. Settings include commission tracking and sub-partner invitations. | Staff and permitted partners can issue email or one-time links. Admins can customize invitation emails, and partner accounts can view their own commissions. Additional partner onboarding steps still need to be verified in the reference workspace. |
| Reports | Date ranges, report templates, dashboard creation, forecast stage probabilities, and per-person currency targets. | Custom charts can group by configured lead fields and pipelines. Shared dashboards combine saved reports and templates and use the viewer’s record access. Forecast includes opportunity values and lead estimates. |
| Automations and AI | Automation templates and a builder with trigger, audience, step and canvas views. The AI area exposes agent templates, activity filters, business knowledge, per-role access, and approval modes. | Multi-step workflows support audience filters and delivery to Zapier, Pabbly Connect, Make, n8n and Google Sheets. Agent templates, role access, draft approval, and microphone entry are available. Extended agent execution modes remain open. |
| HR and users | Attendance, shifts, timesheets, approvals, payroll, expenses, and role and branch views. Invitations have email and set-password modes. Work-week settings include half-day and grace rules, photo and location requirements, and regularisation limits. | Branch policies support overnight shifts and next-day corrections. Email invitations, check-in evidence and correction approval are available. Custom role definitions and team routing order remain open. |
| Settings | All eleven expandable settings groups were opened. They expose business profile and branding, sign-in policies, lead and portal configuration, channels, calling, AI, HR, billing, integrations, and activity logs. Sign-in security includes controls for domains, required company sign-in, IP ranges, and SCIM group rules. | Workspace administrators can require an authenticator and offer Google Workspace or Microsoft Entra sign-in to existing linked staff. Gmail, Microsoft 365, Google Calendar, and WhatsApp Business provide account sign-in or consent after provider app setup. Domain management, mandatory company sign-in, IP allowlists, SCIM provisioning and additional notification controls remain open. |

### Form behavior verified

- The appointment editor offers duration presets from 15 minutes to two hours. Custom booking questions support text, numbers, single and multiple choice, contact information, dates, and geographic fields.
- Selecting **Dropdown** in the lead field editor exposes an option builder. The form has separate requirements for adding and editing a lead, with conditional visibility based on another field.
- Adding a blank invoice line exposes a second item, quantity, and unit price. Its details control exposes further fields such as discount and description. The invoice screen offers separate draft and send actions.
- Report grouping includes date, stage, source, owner, team, pipeline, priority, first- and latest-touch campaigns, and lead fields. The builder offers number, bar, stacked bar, line, donut, table, and funnel views.
- The blank automation builder exposes step categories for record changes, messages, calls, quotes and payments, waits, branching, and other automations. Provider execution remains subject to the workspace's configured connections.
