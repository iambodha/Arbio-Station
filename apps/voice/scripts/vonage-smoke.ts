/** Opt-in room/token connectivity check; does not connect participants or record media. */
import { loadServerConfig, providerConfigFrom, readVonagePrivateKey } from '../apps/server/src/config';
import { createVonageRoom, createVonageToken } from '../packages/providers/src/vonage';

if (process.env.ALLOW_LIVE_SMOKE_TESTS !== 'true') {
  console.error('Skipped. Set ALLOW_LIVE_SMOKE_TESTS=true explicitly for a Vonage room test.');
  process.exit(2);
}
const server = loadServerConfig(process.env);
const config = providerConfigFrom(process.env, server, readVonagePrivateKey(server.vonagePrivateKeyPath));
try {
  const room = await createVonageRoom(config);
  console.log('PASS Vonage routed room creation');
  const tokens = await Promise.all((['guest','human','operator'] as const).map(role=>createVonageToken(config,room.sessionId,role)));
  if (tokens.some(token=>token.length<16) || new Set(tokens).size!==tokens.length) throw new Error('token_validation');
  console.log('PASS Distinct short-lived participant grants generated');
  console.log('No participant joined, media was not sent, and IDs/private keys/tokens were not printed. Browser media validation is separate.');
} catch (error) {
  const status=error instanceof Error?error.message.match(/\b(401|402|403|404|429|500|502|503)\b/)?.[1]:undefined;
  console.error(`FAIL Vonage room/token connectivity${status?` (HTTP ${status})`:''}. Credential values were not printed.`);
  process.exitCode=1;
}
