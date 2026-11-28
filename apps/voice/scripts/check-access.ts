import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const configured = (name: string): boolean => Boolean(process.env[name]?.trim());
const checks = [
  { provider: 'Google Gemini', ready: configured('GOOGLE_API_KEY'), next: 'Native Live speech-thinking and contextual text supervisor; no separate translator required.' },
  { provider: 'Gradium', ready: configured('GRADIUM_API_KEY'), next: 'Original streaming transcription plus two concurrent speech-to-speech translation directions.' },
  { provider: 'Vonage Video', ready: configured('VONAGE_APPLICATION_ID') && existsSync(resolve(process.env.VONAGE_PRIVATE_KEY_PATH ?? '.secrets/vonage.key')), next: 'Application ID plus private key file; Video API access required.' },
  { provider: 'Qontext', ready: configured('QONTEXT_API_KEY') && configured('QONTEXT_API_URL'), next: 'Optional approved-context retrieval.' },
  { provider: 'Tavily', ready: configured('TAVILY_API_KEY'), next: 'Optional explicit public-web search.' },
];
for (const check of checks) console.log(`${check.ready ? 'CONFIGURED' : 'MISSING'}  ${check.provider}: ${check.next}`);
console.log('\nConfiguration presence does not mean API access or live audio has passed validation. No credential values were printed.');
