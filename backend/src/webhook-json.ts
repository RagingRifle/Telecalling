// Provider IDs can exceed the range of a safe JavaScript number.
export function webhookJson(rawBody: Buffer, idFields: ReadonlySet<string>): unknown {
  try {
    return JSON.parse(rawBody.toString('utf8'), (key: string, value: unknown, context?: { source?: string }) => {
      const source = context?.source;
      return idFields.has(key) && typeof value === 'number' && source && /^\d+$/.test(source) ? source : value;
    });
  } catch { return undefined; }
}
