// Side-effect module: imported first in main.tsx so the token leaves the URL before the router is created.
import { captureGuestTokenFromLocation } from './guestToken';

captureGuestTokenFromLocation();
