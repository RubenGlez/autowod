import { loadSettings } from './settings';

export const baseUrl = 'https://wodbuster.com';

export const settings = loadSettings(process.env);
export const email = settings.email;
export const password = settings.password;
export const twoCaptchaApiKey = settings.twoCaptchaApiKey;
export const reservationsPreferences = settings.days;
export const isCI = process.env.CI === 'true';
