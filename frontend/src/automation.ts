export const automationDestinations = [
  { id: 'zapier', name: 'Zapier', action: 'Send to Zapier', setup: 'Choose Webhooks by Zapier → Catch Hook and paste the URL from the trigger.' },
  { id: 'pabbly', name: 'Pabbly Connect', action: 'Send to Pabbly Connect', setup: 'Choose Webhook by Pabbly as the trigger and paste its webhook URL.' },
  { id: 'make', name: 'Make', action: 'Send to Make', setup: 'Add Webhooks → Custom webhook to your scenario. Paste the URL and enter its API key if enabled.' },
  { id: 'n8n', name: 'n8n', action: 'Send to n8n', setup: 'Add a POST Webhook node and use its production URL. For header authentication, set Authorization to Bearer followed by your token.' },
  { id: 'google-sheets', name: 'Google Sheets', action: 'Append to Google Sheets', setup: 'Enable the Google Sheets API, create a service account key, and share the spreadsheet with the service account as an Editor.' },
] as const

export const automationEventColumns = ['eventId', 'test', 'trigger', 'occurredAt', 'ruleId', 'recordId', 'recordType', 'recordTitle', 'status', 'leadId']

export function sampleAutomationEvent() {
  return {
    eventId: crypto.randomUUID(), test: true, trigger: 'Lead created', occurredAt: new Date().toISOString(), ruleId: 'test-rule',
    recordId: 'test-lead', recordType: 'leads', recordTitle: 'Sample admissions enquiry', status: 'New enquiry', leadId: 'test-lead',
  }
}
