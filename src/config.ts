export const API_URL = import.meta.env.VITE_API_URL || '/api';
export const getApiUrl = (endpoint: string) => {
  // ensure endpoint starts with /
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  // if API_URL ends with /api, we map /api/auth to /api/auth
  // if endpoint already includes /api, we might need to strip it if API_URL also has it
  const cleanEndpoint = path.startsWith('/api/') ? path.replace('/api', '') : path;
  
  // if API_URL is something like https://backend.com/api
  return `${API_URL}${cleanEndpoint}`;
};
