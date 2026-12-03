import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthController, CrmController, MessagesController } from './crm.controller.js';
import { PrismaService } from './prisma.service.js';
import { AuthGuard, StaffGuard } from './auth.js';
import { RecordsService } from './records.service.js';
import { PublicVaultController, VaultController, VaultService } from './vault.js';
import { VoiceController, Workflows } from './workflows.js';
import { WorkspaceEvents } from './workspace-events.js';
import { AiController, InboundController, InboundService, PartnerController } from './integrations.js';
import { AttendanceController } from './attendance.js';
import { HrSelfServiceController } from './hr-self-service.js';
import { AttendancePolicy, AttendancePolicyController } from './attendance-policy.js';
import { AttendanceCorrectionsController } from './attendance-corrections.js';
import { AttendanceEvidenceController } from './attendance-evidence.js';
import { VoiceStreaming, VoiceStreamingController } from './voice-stream.js';
import { MetaChannelConnections, MetaChannelConnectionsController } from './meta-channel-connection.js';
import { MetaWebhookController } from './meta-webhook.js';
import { ProviderAppSettingsController } from './provider-app-settings.js';
import { ProviderSettings, ProviderSettingsController } from './provider-settings.js';
import { IntegrationConfig } from './integration-config.js';
import { LeadCaptureController } from './lead-capture.js';
import { SmsDelivery } from './sms-delivery.js';
import { GoogleCalendarConnection, GoogleCalendarConnectionController } from './google-calendar-connection.js';
import { GoogleAppointmentSync } from './google-appointment-sync.js';
import { PublicWebsiteController, WebsiteController, WebsiteService } from './website.js';
import { ResendWebhookController } from './resend-webhook.js';
import { DatabaseBackups } from './database-backups.js';
import { BroadcastController, Broadcasts } from './broadcasts.js';
import { BookingManagementController, BookingPagesController, Bookings, PublicBookingsController } from './bookings.js';
import { LeadPortal, LeadPortalLinksController, LeadPortalSettingsController, PublicLeadPortalController } from './lead-portal.js';
import { EmailSequences, EmailSequencesController } from './email-sequences.js';
import { InvoiceReminders } from './invoice-reminders.js';
import { BillingProfileController } from './billing-profile.js';
import { BillingEmailController } from './billing-email.js';
import { InvoicePaymentLinksController, RazorpayLinks, RazorpayWebhookController } from './razorpay.js';
import { PartnerInvitations, PartnerInvitationsController, PublicPartnerInvitationsController } from './partner-invitations.js';
import { ForecastController } from './forecast.js';
import { WorkflowPlans } from './workflow-plans.js';
import { AiActivity, AiActivityController } from './ai-activity.js';
import { AssistantVoiceController } from './assistant-voice.js';
import { PublicStaffInvitationsController, StaffInvitations, StaffInvitationsController } from './staff-invitations.js';
import { NotificationPreferencesController, WorkspaceProfileController } from './workspace-settings.js';
import { MailboxConnection, MailboxConnectionController } from './mailbox-connection.js';
import { WhatsAppConnection, WhatsAppConnectionController } from './whatsapp-connection.js';
import { CompanySignIn, CompanySignInAccountController, CompanySignInSettingsController, PublicCompanySignInController } from './company-sign-in.js';
import { SignInSettingsController } from './sign-in-settings.js';

@Module({
  imports: [],
  controllers: [AppController, AuthController, CrmController, MessagesController, VaultController, PublicVaultController, VoiceController, AiController, AiActivityController, AssistantVoiceController, InboundController, LeadCaptureController, PartnerController, AttendanceController, HrSelfServiceController, AttendancePolicyController, AttendanceCorrectionsController, AttendanceEvidenceController, VoiceStreamingController, MetaWebhookController, MetaChannelConnectionsController, ProviderSettingsController, ProviderAppSettingsController, PublicWebsiteController, WebsiteController, ResendWebhookController, BroadcastController, GoogleCalendarConnectionController, BookingPagesController, PublicBookingsController, BookingManagementController, LeadPortalLinksController, LeadPortalSettingsController, PublicLeadPortalController, BillingProfileController, BillingEmailController, InvoicePaymentLinksController, RazorpayWebhookController, PartnerInvitationsController, PublicPartnerInvitationsController, ForecastController, StaffInvitationsController, PublicStaffInvitationsController, WorkspaceProfileController, NotificationPreferencesController, MailboxConnectionController, WhatsAppConnectionController, EmailSequencesController, SignInSettingsController, CompanySignInSettingsController, CompanySignInAccountController, PublicCompanySignInController],
  providers: [AppService, PrismaService, AuthGuard, StaffGuard, RecordsService, AttendancePolicy, Workflows, WorkflowPlans, VaultService, WorkspaceEvents, AiActivity, InboundService, VoiceStreaming, ProviderSettings, IntegrationConfig, WebsiteService, DatabaseBackups, Broadcasts, SmsDelivery, GoogleCalendarConnection, GoogleAppointmentSync, Bookings, LeadPortal, RazorpayLinks, PartnerInvitations, StaffInvitations, MailboxConnection, WhatsAppConnection, MetaChannelConnections, EmailSequences, InvoiceReminders, CompanySignIn],
})
export class AppModule {}
