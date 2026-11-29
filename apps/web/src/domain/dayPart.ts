/** Greeting bucket from the stay's local hour. en-GB 2-digit h23 so the hour parses in every UI locale. */
export function dayPart(at: Date, timeZone: string): 'morning' | 'afternoon' | 'evening' {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(at));
  return hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
}
