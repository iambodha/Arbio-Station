// Side-effect module: imported first in main.tsx so the token leaves the URL before the router is created.
import { initAuth } from '../../auth/session';
import { captureToken } from '../../auth/token';

initAuth(captureToken());
