/** Case API base URL (apps/api). Override with VITE_API_URL. */
export const API_URL: string =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_URL || 'http://localhost:8787';
