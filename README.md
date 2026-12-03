
# CRM

CRM is a desktop and mobile-friendly admissions workspace for lead qualification, student records, applications, documents, communications, and team operations.

## Run locally

Use Node.js 22.22.3+ or 24.15+, npm, and Docker Desktop. Install dependencies in `frontend` and `backend` with `npm ci` if they are missing.

1. Run `./start.ps1` from the project root. On a fresh checkout it generates the session and document encryption keys in `backend/.env`.
2. Set `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, and `COMPANY_NAME` in `backend/.env`. Use at least 12 characters for the password. For an existing environment, copy any missing settings from `backend/.env.example`.
3. Run `./start.ps1` again. It starts PostgreSQL and Redis, generates the Prisma client, applies migrations, and starts both development servers.
4. Open [CRM](http://localhost:5173/) and sign in with the configured account. For a browser-only walkthrough, choose **Explore demo workspace**. Demo edits reset on refresh.

## Native mobile app

The Expo app in [mobile](mobile/README.md) uses the same CRM account and API. It includes local demo mode and EAS profiles for an Android APK, an internal iOS build, and store builds.

## Storage and communications

Sign in as a workspace admin and open **Settings → Integrations → Connect**. WhatsApp Business, Gmail, Microsoft 365, Google Calendar, Facebook and Instagram open the provider’s authorization flow when the deployment’s apps are ready. The CRM encrypts saved credentials. Provider-specific settings are in the other Integrations tabs.

| Capability | Configuration |
| --- | --- |
| Document vault | In **Cloudflare R2**, enter the account ID, private bucket, jurisdiction, and bucket-scoped Object Read & Write credentials. New uploads use the chosen bucket. Existing files use their original storage. Keep the server's `DOCUMENT_ENCRYPTION_KEY` and any legacy storage settings to read older files. [Cloudflare R2 setup](https://developers.cloudflare.com/r2/get-started/s3/) |
| Email and report schedules | In **Email**, connect Gmail or Microsoft 365 through its consent screen, or configure SMTP or Resend. Outgoing CRM email, invitations, reports, and campaigns use the connected sender. |
| WhatsApp | Choose **Connect WhatsApp** to open Meta’s business and phone number selector. Meta can verify an eligible number already used in the WhatsApp Business app. A manual setup is available under **Messaging**. |
| Facebook and Instagram | Choose **Log in with Facebook** to connect a managed Page or **Connect Instagram** to authorize a professional Instagram account. The CRM can also receive Facebook and Instagram Instant Form leads through the connected Page when Meta grants lead access. |
| Voice | In **Calling**, select Exotel, Twilio, or Smartflo and fill in that provider's credentials. Switching providers keeps your saved credentials for the other providers. Queue processing requires `REDIS_URL`. [Smartflo Click to Call](https://docs.smartflo.tatatelebusiness.com/reference/v1click_to_call-1) |
| AI drafts and call summaries | In **Language model**, enter a supported HTTPS Chat Completions URL, model ID, and API key. AI team tests use the submitted text and published workspace knowledge. |
| Live AI speech | In **AI speech**, choose an OpenAI Realtime model, speaking voice, and transcription model for Smartflo and enter the Realtime API key. |
| REST API reference | Set `ENABLE_API_DOCS=true` to serve Swagger at `/docs`. |

## Provider sign-in setup

Open **Settings → Integrations → Connect** and choose a provider. If this workspace needs a provider app, the button opens first-time setup with the provider dashboard and the exact URLs to register. Save the app there to continue to sign-in. Gmail and Google Calendar can share one Google OAuth web client. The workspace stores app secrets encrypted. Deployment-wide app credentials can also be supplied through the environment variables below.

- **Gmail.** Enable the Gmail API and allow the app to request `gmail.send` and basic account identity. Set `GOOGLE_EMAIL_CLIENT_ID` and `GOOGLE_EMAIL_CLIENT_SECRET`, or leave both blank to reuse the Google Calendar OAuth web client. Register the frontend’s `/email-connect/gmail` URL. Set `GOOGLE_EMAIL_REDIRECT_URI` to override the default. [Google web server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Gmail API sending](https://developers.google.com/workspace/gmail/api/guides/sending)
- **Microsoft 365.** Register an Entra web application for the accounts you intend to connect. Add delegated `User.Read` and `Mail.Send` permissions and allow offline access. Set `MICROSOFT_EMAIL_CLIENT_ID` and `MICROSOFT_EMAIL_CLIENT_SECRET`. Register the frontend’s `/email-connect/outlook` URL or set `MICROSOFT_EMAIL_REDIRECT_URI` explicitly. [Microsoft OAuth web application setup](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) · [Microsoft Graph sendMail](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0)
- **WhatsApp Business.** Configure an approved Meta Embedded Signup app for the CRM’s HTTPS frontend. Set `WHATSAPP_EMBEDDED_APP_ID`, `WHATSAPP_EMBEDDED_APP_SECRET`, and `WHATSAPP_EMBEDDED_CONFIG_ID`. The flow defaults to v5. Set `WHATSAPP_EMBEDDED_SIGNUP_VERSION=v4` if the deployment still uses a v4 flow. Existing Business app numbers skip registration after Meta verifies them. A new number can require a PIN. Set `WHATSAPP_EMBEDDED_API_ORIGIN` to the public HTTPS API origin for automatic reply setup. If a subscription fails, **Enable WhatsApp replies** retries it. [Meta Embedded Signup v5](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/version-5) · [WhatsApp Business app onboarding](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)
- **Facebook Pages.** Configure Facebook Login for Business for a user access token and approved `pages_show_list`, `pages_manage_metadata` and `pages_messaging` permissions. Set the `FACEBOOK_CONNECT_APP_ID`, `FACEBOOK_CONNECT_APP_SECRET`, and `FACEBOOK_CONNECT_CONFIG_ID`. Register the frontend’s `/connect/facebook` URL or set `FACEBOOK_CONNECT_REDIRECT_URI`. For Instant Forms, also approve `leads_retrieval` and grant lead access to the app on the Page. [Messenger account setup](https://developers.facebook.com/documentation/business-messaging/messenger-platform/get-started) · [Meta Lead Ads webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-leadgen/)
- **Instagram Direct.** Use Business Login for Instagram. Enter the Instagram product’s app ID and secret as `INSTAGRAM_CONNECT_APP_ID` and `INSTAGRAM_CONNECT_APP_SECRET`. Register `/connect/instagram` or set `INSTAGRAM_CONNECT_REDIRECT_URI`. Approve `instagram_business_basic` and `instagram_business_manage_messages`. The Integrations screen shows when the current token is approaching expiry. [Business Login for Instagram](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login)

Set `META_CONNECT_API_ORIGIN` to your public HTTPS API origin for Facebook and Instagram webhooks. In the Meta App Dashboard, register `/integrations/meta/connected/facebook` for the Page object and `/integrations/meta/connected/instagram` for the Instagram object. Set matching `FACEBOOK_CONNECT_VERIFY_TOKEN` and `INSTAGRAM_CONNECT_VERIFY_TOKEN` values on the server. Use `INSTAGRAM_CONNECT_WEBHOOK_SECRET` if the webhook signing app secret differs from the Instagram OAuth secret. Subscribe the Page to `messages` and, for Lead Ads, `leadgen`. Subscribe Instagram to `messages`. The CRM links the selected account to its workspace and subscribes that account after authorization. [Meta Webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started) · [Instagram webhook setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup)

When registering a workspace’s own Facebook or Instagram app, use the callback URL and verify token shown under **Set up incoming events** in that provider’s setup dialog. WhatsApp Embedded Signup requires an HTTPS frontend registered with Meta. The button on an HTTP installation opens the HTTPS setup guidance. [Meta Embedded Signup implementation](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation)

Gmail and Microsoft 365 grant permission to send from the selected account. Shared Inbox receives email through the inbound integrations described below. **Chat → Email sequences** lets admins and managers enroll opted-in leads and students in timed emails. Delivery requires the Redis worker and a connected sender.

## Google Calendar and Meet

Enable the Google Calendar API in Google Cloud and create an OAuth 2.0 web client. Open **Connect Google Calendar** and register the exact redirect URL shown in setup. Save the client ID and secret in the dialog to continue to Google. For deployment-wide setup, use `GOOGLE_CALENDAR_CLIENT_ID` and `GOOGLE_CALENDAR_CLIENT_SECRET`. `GOOGLE_CALENDAR_REDIRECT_URI` can override the default callback for a deployment-wide app. [Google OAuth web client setup](https://developers.google.com/identity/protocols/oauth2/web-server)

Connect the Google account that will host the workspace’s appointments. In **Appointments → Calendar**, add or edit an appointment and select **Sync to Google Calendar**. Select **Create a Google Meet link** for online meetings. Enter a guest email to send a calendar invitation. An appointment with no end time uses 30 minutes. Open the saved appointment for the Google event and Meet links. Rescheduling or cancelling a synced appointment updates its Google event. [Google Calendar events](https://developers.google.com/workspace/calendar/api/guides/create-events)

Choose **Allow booking pages to check calendar availability** when connecting or reconnecting Google Calendar. After granting access, use **Appointments → Booking pages** to block slots that overlap busy periods in the workspace calendar. A guest can reschedule or cancel through the private link on the booking confirmation or in an email reminder. [Google Calendar availability](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query)

## Lead workflows

- **Leads** contains follow-ups, contacts, companies, opportunities, and fixed or refreshing lists. Shared lists show each staff member the leads they can access. **Possible duplicates** combines missing profile details and archives the duplicate. Activity remains available according to existing permissions.
- **Settings** contains pipelines, lead tags, and intake routing. Active source-specific routing rules distribute enquiries among eligible staff. Explicit owners configured on individual forms take precedence.
- Enable **Settings → Customer portal** and choose the public progress labels and requested documents. Turn on uploads if customers should submit those files. Open **Customer portal** on a lead to issue the private link and review submissions. Rejected files can be replaced. Files appear in the student vault after lead conversion.
- To send the portal link through WhatsApp, connect the workspace’s WhatsApp Business sender. Enter the name and language of a Meta-approved template with one positional body variable for the full link. The **Send WhatsApp link** action requires a valid phone number with country code and recorded consent. [Meta WhatsApp templates](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/)
- **Settings → Billing documents** can schedule email reminders before or after an unpaid invoice’s due date. The workspace worker checks the outstanding balance before sending each reminder.
- In **Settings → Integrations → Payments**, subscribe the configured Razorpay webhook to `refund.processed`. Signed partial and full refunds for CRM payment links update the invoice balance, net receipts and any calculated partner commission. The original payment amount and refunded amount are visible in Finance. [Razorpay refund events](https://razorpay.com/docs/webhooks/refunds/)
- **Automations** workflows can send steps to configured Zapier, Pabbly Connect, Make, n8n and Google Sheets destinations. An unconfirmed delivery stops the workflow for review. The run history identifies the destination and outcome.
- **Partners → Invitation email** lets workspace admins customize the message using `{{partner}}`, `{{workspace}}` and `{{invitationLink}}`. Signed-in partners can review their commissions in **Commissions**.

## Dashboards, work weeks, and sign-in

- **Reports → Dashboards** combines templates and saved reports in a single view. A shared link opens the dashboard for signed-in staff who can view reports. Each set of results uses the viewer’s existing record access.
- **Settings → Work week** configures the workspace default and individual branch work weeks. Mark shifts that end the next day to keep their check-in, check-out and corrections on the shift’s start date.
- **Settings → Security** lets administrators require an authenticator for admins or all staff. Administrators set up their own authenticator first. Covered staff complete setup before accessing workspace data.
- Administrators can configure **Workspace company sign-in** with a Google Workspace OAuth web client or a Microsoft Entra app registered for the workspace directory. Register the exact callback shown in Security. It defaults to the first `FRONTEND_URL` origin followed by `/company-sign-in/callback`. Set `COMPANY_SIGN_IN_REDIRECT_URI` to override the origin if needed. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [Microsoft OpenID Connect](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc)
- Staff sign in to the CRM to link their company account in **Settings → Security**. For Google Workspace, the verified company email must match the CRM email. On their next visit they can choose **Company sign-in** and enter the workspace code. Existing authenticator requirements apply. Password sign-in remains available.

## Inbound integrations

Verified provider relays can send normalized events to `/integrations/leads`, `/integrations/messages`, and `/integrations/calls`. Configure `INBOUND_TENANT_ID`, `INBOUND_WEBHOOK_SECRET`, and optionally `INBOUND_OWNER_ID`. Sign each request with `X-Folio-Timestamp` as Unix seconds and `X-Folio-Signature` as the hexadecimal HMAC-SHA256 of `timestamp`, a period, and the raw JSON bytes. Relay event IDs deduplicate lead and message creation. Call events match by CRM call ID or the provider reference.

- Lead events carry `id`, `source`, `name`, and optionally `email`, `phone`, `country`, `course`, and `consent`.
- Message events carry `id`, `channel`, `sender`, and `message`, with optional `name` and `subject`.
- Call events carry `id`, `callId` or `reference`, `status`, and an ISO `timestamp`, with optional `transcript`, `summary`, and `score`.

Open **Settings → Integrations** as a workspace admin. Use the public HTTPS API address for webhooks.

- **Messaging** contains WhatsApp Business, Facebook Messenger, Instagram Direct, and MSG91 SMS. Accounts connected through Meta use the deployment’s webhooks. For a manual connection, register the callback shown in its setup panel. [Messenger Send API](https://www.postman.com/meta/messenger-platform-api/request/0mu35la/text-message) · [Instagram Messaging API](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api)
- **Meta Lead Ads** uses the same Facebook Page connection as Messenger. Grant lead retrieval access and subscribe the app and Page to the leadgen field. The CRM retrieves the form by its lead ID and records the form and ad IDs. [Meta Lead Ads webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-leadgen/)
- **Google Ads lead forms** uses the webhook URL and key shown under **Lead sources**. Enter both in the lead form asset, then use Google's test control. Live submissions appear under **Leads**. [Google Ads webhook setup](https://support.google.com/google-ads/answer/16729613)
- **External forms** uses the JSON example under **Lead sources**. Send a server-to-server POST with the capture key in the Authorization Bearer header. Reuse the submission ID when retrying a delivery.
- **MSG91 SMS** uses the configured template and its case-sensitive variables. Send from the SMS tab in **Chat**. The history shows when MSG91 accepts a submission. [MSG91 Send SMS API](https://docs.msg91.com/sms/send-sms)

For native inbound Resend email, set `RESEND_INBOUND_TENANT_ID`, `RESEND_INBOUND_WEBHOOK_SECRET`, and `RESEND_INBOUND_API_KEY`. Subscribe the public HTTPS `/integrations/resend` endpoint to `email.received`. The CRM retrieves the email after verifying its webhook signature and puts the body in the shared Inbox. [Resend inbound email](https://resend.com/features/inbound) · [Received Email API](https://resend.com/docs/api-reference/emails/retrieve-received-email)

Open **Settings → Website** to enable the enquiry form and live chat. The settings page provides standalone URLs and iframe embed code. Use the public HTTPS frontend address when embedding. Website messages appear under **Chat → Website**. **Chat → Automated replies** supports keyword rules for website chat.

To send a broadcast, record email or WhatsApp opt-in on the relevant contacts. Create the broadcast, mark it **Ready for review**, open it again, and choose **Queue broadcast**. For WhatsApp, use an approved template name and its language code. The worker checks each recipient’s consent at delivery time and records the result. [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview)

In **Documents → Shared links**, add a recipient email to require a one-time code. The code uses the workspace email connection. The share activity screen lists opens, code verification, file views, downloads and uploads.

In **AI Team → Assistant**, staff can generate drafts and review application checklists. A vault file’s **Analyze document with AI** action requires a model that accepts image and PDF inputs. [File inputs](https://developers.openai.com/api/docs/guides/file-inputs) · [Images and vision](https://developers.openai.com/api/docs/guides/images-vision?api-mode=chat)

### Smartflo AI calling

In **Calling**, select Smartflo and enter the dialler credentials, Voice Bot API key, public `wss://` origin of your API, and a unique Voice Bot webhook secret of at least 32 characters. Configure **AI speech** for the conversation and **Language model** for the post-call summary and score.

In Smartflo, configure a dynamic Voice Bot using `POST /integrations/voice/endpoint`. Add the `X-Folio-Voice-Secret` header and map `folioCallId` from the outbound request’s custom identifier or map `reference` from `ref_id`. Assign that Voice Bot as the destination for the Click-to-Call Support API key. CRM issues a short-lived token for `/integrations/voice/media` and bridges the audio using PCMU. A lead must consent to phone contact and AI-assisted transcription, and an active **First caller** agent must exist. Calls without AI consent use the staff dialler when configured. [Smartflo streaming setup](https://docs.smartflo.tatatelebusiness.com/docs/copy-of-standard-operating-procedure-sop-for-voice-streaming) · [Realtime conversation protocol](https://developers.openai.com/api/docs/guides/realtime-conversations)

Smartflo call outcomes can also be sent by a verified relay to the normalized call event endpoint. The audio bridge was exercised with local Smartflo and model simulations. Live Smartflo routing, transcription quality, and provider credentials require an end-to-end deployment check.

## Database backups

Set `BACKUP_DIRECTORY` to an absolute path on durable storage and `BACKUP_ENCRYPTION_KEY` to a separate 32-byte key encoded as 64 hexadecimal characters. Install a PostgreSQL-compatible `pg_dump` on the backend host or set its full path in `BACKUP_PG_DUMP`. The server creates an authenticated, encrypted PostgreSQL archive at startup when one is due and checks hourly. `BACKUP_RETENTION_DAYS` defaults to 30. Use `BACKUP_DATABASE_URL` for a direct backup connection when needed. Backend replicas should share the same backup directory.

From `backend`, verify an archive with `node --env-file=.env src/backup-file.ts --verify ARCHIVE`. To prepare a recovery test, use `--decrypt ARCHIVE NEW_OUTPUT_FILE` and restore the resulting custom-format dump into an isolated PostgreSQL database with `pg_restore`. Keep `DOCUMENT_ENCRYPTION_KEY` and `AUTH_SECRET` available for recovered documents and encrypted integration settings. For R2/S3-hosted files, maintain bucket backups and retain the storage profiles needed to retrieve older versions.

## Mobile access

The CRM can be installed from compatible mobile browsers when served over HTTPS. On iOS use **Share → Add to Home Screen**. On Android use the browser’s **Install** or **Add to Home screen** action. [Installing web apps](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)

## Verification

- In `frontend`, run `npm run build`.
- In `backend`, run `npm test` for unit tests. With the migrated local database running, run `node --env-file=.env node_modules/vitest/vitest.mjs run --config ./vitest.config.e2e.ts` for API tests.
- See [the implementation checklist](IMPLEMENTATION_CHECKLIST.md) for delivered workflows, provider dependencies, and open scope.
